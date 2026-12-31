import fs from "node:fs";
import path from "node:path";
import { toEventSelector } from "viem";
import { describe, expect, it } from "vitest";

import {
  buildAdminOpId,
  buildSpendId,
  GUARD_STORAGE_SLOT,
  MODULE_GUARD_STORAGE_SLOT,
  WINDOW_BPS_KEY,
  WINDOW_SECONDS_KEY,
  windowAbsParamKey,
  deriveLimits,
  isPausedAt,
  reduceAdminOp,
  reduceSafe,
  reduceTreasuryPause,
  type SafeState,
} from "../../src/economy/safe-treasury";
import { decodeCallValue, decodePolicyKind, groupPolicies } from "../../src/economy/treasury";

import { encodeAbiParameters, keccak256, toBytes } from "viem";

const param = (paramKey: string, value: string, blockNumber: bigint, id: string) => ({ paramKey, value, blockNumber, id });
const TA = "0x00000000000000000000000000000000000000A1";
const TB = "0x00000000000000000000000000000000000000B2";
const ta = TA.toLowerCase();
const tb = TB.toLowerCase();
const GUARD = "0x00000000000000000000000000000000000000aa";
const ZERO = "0x0000000000000000000000000000000000000000";

const fresh = (): SafeState => reduceSafe(null, { kind: "registered", communityId: 4, safe: "0xSAFE", owners: ["0xO1"], threshold: 1n });

describe("minimal Safe v1.5.0 ABI (SHI-247 S1)", () => {
  const abi = JSON.parse(fs.readFileSync(path.join(process.cwd(), "abis", "Safe.json"), "utf8")).abi as Array<{ type: string; name: string }>;
  const events = abi.filter((x) => x.type === "event");

  it("has exactly the custody and execution events the projection needs", () => {
    expect(events.map((e) => e.name).sort()).toEqual(
      [
        "AddedOwner",
        "ApproveHash",
        "ChangedFallbackHandler",
        "ChangedGuard",
        "ChangedModuleGuard",
        "ChangedThreshold",
        "DisabledModule",
        "EnabledModule",
        "ExecutionFailure",
        "ExecutionFromModuleFailure",
        "ExecutionFromModuleSuccess",
        "ExecutionSuccess",
        "RemovedOwner",
        "SafeReceived",
      ].sort()
    );
  });

  it("topic hashes match the canonical Safe signatures", () => {
    const selector = (name: string) => toEventSelector(events.find((e) => e.name === name) as never);
    expect(selector("ExecutionSuccess")).toBe(toEventSelector("ExecutionSuccess(bytes32,uint256)"));
    expect(selector("ExecutionFailure")).toBe(toEventSelector("ExecutionFailure(bytes32,uint256)"));
    expect(selector("AddedOwner")).toBe(toEventSelector("AddedOwner(address)"));
    expect(selector("RemovedOwner")).toBe(toEventSelector("RemovedOwner(address)"));
    expect(selector("ChangedThreshold")).toBe(toEventSelector("ChangedThreshold(uint256)"));
    expect(selector("ChangedGuard")).toBe(toEventSelector("ChangedGuard(address)"));
    expect(selector("ChangedModuleGuard")).toBe(toEventSelector("ChangedModuleGuard(address)"));
    expect(selector("EnabledModule")).toBe(toEventSelector("EnabledModule(address)"));
    expect(selector("DisabledModule")).toBe(toEventSelector("DisabledModule(address)"));
    expect(selector("ExecutionFromModuleSuccess")).toBe(toEventSelector("ExecutionFromModuleSuccess(address)"));
    expect(selector("ExecutionFromModuleFailure")).toBe(toEventSelector("ExecutionFromModuleFailure(address)"));
    expect(selector("ChangedFallbackHandler")).toBe(toEventSelector("ChangedFallbackHandler(address)"));
    expect(selector("ApproveHash")).toBe(toEventSelector("ApproveHash(bytes32,address)"));
    expect(selector("SafeReceived")).toBe(toEventSelector("SafeReceived(address,uint256)"));
  });
});

describe("ABI copy keeps the hand-maintained Safe ABI", () => {
  it("copy-ponder-abis.js does not delete Safe.json or TrackedToken.json", () => {
    const script = fs.readFileSync(path.join(process.cwd(), "..", "..", "scripts", "copy-ponder-abis.js"), "utf8");
    expect(script).toContain('HAND_MAINTAINED_ABIS = new Set(["Safe.json", "TrackedToken.json"])');
  });
});

describe("custody projection", () => {
  it("registers the Safe with the owners and threshold read at discovery", () => {
    expect(fresh()).toMatchObject({ communityId: 4, safe: "0xsafe", owners: ["0xo1"], threshold: 1n, guardInstalled: false, modules: [] });
  });

  it("tracks owners and threshold", () => {
    let s = reduceSafe(fresh(), { kind: "ownerAdded", owner: "0xO2" });
    s = reduceSafe(s, { kind: "thresholdChanged", threshold: 2n });
    s = reduceSafe(s, { kind: "ownerRemoved", owner: "0xo1" });
    expect(s.owners).toEqual(["0xo2"]);
    expect(s.threshold).toBe(2n);
    expect(reduceSafe(s, { kind: "ownerAdded", owner: "0xO2" }).owners).toEqual(["0xo2"]);
  });

  it("the guard is installed only when BOTH slots hold the policy guard", () => {
    let s = reduceSafe(fresh(), { kind: "policyGuardSet", guard: GUARD });
    s = reduceSafe(s, { kind: "guardChanged", guard: GUARD });
    expect(s.guardInstalled).toBe(false);
    s = reduceSafe(s, { kind: "moduleGuardChanged", moduleGuard: GUARD });
    expect(s).toMatchObject({ guard: GUARD, moduleGuard: GUARD, guardInstalled: true });
    s = reduceSafe(s, { kind: "guardChanged", guard: ZERO });
    expect(s.guardInstalled).toBe(false);
  });

  it("a different guard in a slot is not the policy guard", () => {
    let s = reduceSafe(fresh(), { kind: "policyGuardSet", guard: GUARD });
    s = reduceSafe(s, { kind: "guardChanged", guard: "0x00000000000000000000000000000000000000bb" });
    s = reduceSafe(s, { kind: "moduleGuardChanged", moduleGuard: GUARD });
    expect(s.guardInstalled).toBe(false);
  });

  it("tracks enabled modules and the bound timelock", () => {
    let s = reduceSafe(fresh(), { kind: "moduleEnabled", module: "0xM1" });
    s = reduceSafe(s, { kind: "timelockBound", timelock: "0xTL" });
    expect(s.modules).toEqual(["0xm1"]);
    expect(s.timelock).toBe("0xtl");
    s = reduceSafe(s, { kind: "moduleDisabled", module: "0xm1" });
    expect(s.modules).toEqual([]);
  });

  it("creates the row when the guard is announced before the Safe is discovered", () => {
    const s = reduceSafe(null, { kind: "policyGuardSet", guard: GUARD, communityId: 9 });
    expect(s).toMatchObject({ communityId: 9, safe: null, guard: null });
    expect(s.policyGuard).toBe(GUARD);
  });
});

describe("pause with auto-expiry", () => {
  it("is paused only until the stored time", () => {
    const p = reduceTreasuryPause(null, { kind: "paused", by: "0xG", until: 1000n });
    expect(isPausedAt(p, 999n)).toBe(true);
    expect(isPausedAt(p, 1000n)).toBe(false);
    expect(isPausedAt(null, 1n)).toBe(false);
  });

  it("an unpause ends it immediately", () => {
    let p = reduceTreasuryPause(null, { kind: "paused", by: "0xG", until: 1000n });
    p = reduceTreasuryPause(p, { kind: "unpaused", by: "0xH" });
    expect(isPausedAt(p, 10n)).toBe(false);
    expect(p.by).toBe("0xh");
  });
});

describe("announce-then-execute admin ops", () => {
  it("builds ids and follows announced -> executed or cancelled", () => {
    expect(buildAdminOpId(4, "0xAB")).toBe("4:0xab");
    let op = reduceAdminOp(null, { kind: "announced", communityId: 4, opHash: "0xAB", eta: 500n });
    expect(op).toMatchObject({ status: "announced", eta: 500n });
    expect(reduceAdminOp(op, { kind: "executed" }).status).toBe("executed");
    expect(reduceAdminOp(op, { kind: "cancelled" }).status).toBe("cancelled");
    op = reduceAdminOp(reduceAdminOp(op, { kind: "executed" }), { kind: "cancelled" });
    expect(op.status).toBe("executed"); // a terminal state never flips
  });

  it("re-announcing a cancelled op reopens it with the new eta", () => {
    let op = reduceAdminOp(null, { kind: "announced", communityId: 4, opHash: "0xab", eta: 500n });
    op = reduceAdminOp(op, { kind: "cancelled" });
    op = reduceAdminOp(op, { kind: "announced", communityId: 4, opHash: "0xab", eta: 900n });
    expect(op).toMatchObject({ status: "announced", eta: 900n });
  });
});

describe("limits are optional and OFF by default (owner decision D4)", () => {
  it("reports off when no cap policy is enabled and no limited spend was seen", () => {
    expect(deriveLimits([], []).enabled).toBe(false);
    expect(deriveLimits([{ kind: "capBps", target: ta, value: 0n }], []).enabled).toBe(false);
  });

  it("reports on with the last window usage per token", () => {
    const limits = deriveLimits(
      [{ kind: "capBps", target: TA, value: 2500n }],
      [
        { token: ta, windowSpent: 10n, windowCap: 100n, at: 1 },
        { token: ta, windowSpent: 30n, windowCap: 100n, at: 2 },
        { token: tb, windowSpent: null, windowCap: null, at: 3 },
      ]
    );
    expect(limits.enabled).toBe(true);
    expect(limits.tokens).toEqual([expect.objectContaining({ token: ta, capBps: 2500n, windowSpent: 30n, windowCap: 100n })]);
  });

  it("is on when the global window bps param is set, even with no spend seen (ParamController state, not history)", () => {
    const limits = deriveLimits([{ kind: "token", target: TA, value: 1n }], [], [param(WINDOW_BPS_KEY, "2000", 5n, "a")]);
    expect(limits).toMatchObject({ enabled: true, windowBps: 2000n });
    expect(limits.tokens[0]).toMatchObject({ token: ta, windowActive: true });
  });

  it("a per-token absolute window cap activates only that token", () => {
    const limits = deriveLimits(
      [{ kind: "token", target: TA, value: 1n }, { kind: "token", target: TB, value: 1n }],
      [],
      [param(windowAbsParamKey(TA), "500", 5n, "a")]
    );
    expect(limits.enabled).toBe(true);
    expect(limits.tokens.find((t) => t.token === ta)).toMatchObject({ windowActive: true, windowAbs: 500n });
    expect(limits.tokens.find((t) => t.token === tb)).toMatchObject({ windowActive: false, windowAbs: 0n });
  });

  it("the latest param value wins and setting it back to 0 turns the limit off", () => {
    const limits = deriveLimits([], [], [param(WINDOW_BPS_KEY, "2000", 5n, "a"), param(WINDOW_BPS_KEY, "0", 9n, "b")]);
    expect(limits.enabled).toBe(false);
  });

  it("a zero window seconds param falls back to the 30 day default", () => {
    expect(deriveLimits([], [], []).windowSeconds).toBe(2_592_000n);
    expect(deriveLimits([], [], [param(WINDOW_SECONDS_KEY, "3600", 1n, "a")]).windowSeconds).toBe(3600n);
  });

  it("param keys match keccak256 of the guard's constants", () => {
    expect(WINDOW_BPS_KEY).toBe(keccak256(toBytes("TREASURY_WINDOW_BPS")));
    expect(WINDOW_SECONDS_KEY).toBe(keccak256(toBytes("TREASURY_WINDOW_SECONDS")));
    expect(windowAbsParamKey("0x00000000000000000000000000000000000000AA")).toBe(
      keccak256(encodeAbiParameters([{ type: "string" }, { type: "address" }], ["TREASURY_WINDOW_ABS", "0x00000000000000000000000000000000000000AA"]))
    );
  });

  it("the Safe guard slots are the keccak256 of the Safe v1.5.0 storage names", () => {
    expect(GUARD_STORAGE_SLOT).toBe(keccak256(toBytes("guard_manager.guard.address")));
    expect(MODULE_GUARD_STORAGE_SLOT).toBe(keccak256(toBytes("module_manager.module_guard.address")));
  });

  it("builds a spend id per community, tx and token", () => {
    expect(buildSpendId(1, "0xAB", "0xTok", 5n)).toBe("1:0xab:0xtok:5");
  });
});

describe("TreasuryAdapter call policies (SHI-244 setCallAllowed)", () => {
  const hex = (s: string) => `0x${Buffer.from(s).toString("hex").padEnd(64, "0")}`;

  it("decodes the CALL kind and the packed selector/allowed value", () => {
    expect(decodePolicyKind(hex("CALL"))).toBe("call");
    expect(decodeCallValue((0xa9059cbbn << 1n) | 1n)).toEqual({ selector: "0xa9059cbb", allowed: true });
    expect(decodeCallValue(0xa9059cbbn << 1n)).toEqual({ selector: "0xa9059cbb", allowed: false });
  });

  it("groups call policies with their selector", () => {
    const grouped = groupPolicies([{ kind: "call", target: ta, value: (0x12345678n << 1n) | 1n }]);
    expect(grouped.call).toEqual([{ target: ta, value: (0x12345678n << 1n) | 1n, enabled: true, selector: "0x12345678" }]);
  });
});
