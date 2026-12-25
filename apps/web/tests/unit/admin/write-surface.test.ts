import { describe, expect, it } from "vitest";

import { decideWriteSurface, type WriteSurfaceInput } from "../../../lib/admin/write-surface";

const base: WriteSurfaceInput = {
  walletConnected: true,
  moduleResolved: true,
  walletCanCall: "unauthorized",
  executorCanCall: "unauthorized",
  governorPresent: false,
  registryTimelockGate: "none",
};
const decide = (patch: Partial<WriteSurfaceInput>) => decideWriteSurface({ ...base, ...patch });

describe("decideWriteSurface while the community modules are unknown (SHI-358)", () => {
  it("a failed read of the modules never enables a write, even for a wallet with the role", () => {
    expect(decide({ modulesRead: "failed", walletCanCall: "verified", governorPresent: true, executorCanCall: "verified" })).toEqual({
      kind: "disabled",
      reason: "modules_unreadable",
    });
    expect(decide({ modulesRead: "failed", moduleResolved: false })).toEqual({ kind: "disabled", reason: "modules_unreadable" });
  });

  it("modules still being read are a check in progress, not a missing module", () => {
    expect(decide({ modulesRead: "loading", moduleResolved: false })).toEqual({ kind: "disabled", reason: "checking" });
    expect(decide({ modulesRead: "loading", walletCanCall: "verified" })).toEqual({ kind: "disabled", reason: "checking" });
  });

  it("a read that cannot run is its own reason, never a missing module and never a write", () => {
    expect(decide({ modulesRead: "unavailable", moduleResolved: false })).toEqual({ kind: "disabled", reason: "modules_unavailable" });
    expect(decide({ modulesRead: "unavailable", walletCanCall: "verified" })).toEqual({ kind: "disabled", reason: "modules_unavailable" });
  });

  it("read modules keep the decision of today", () => {
    expect(decide({ modulesRead: "ready", moduleResolved: false })).toEqual({ kind: "disabled", reason: "module_unresolved" });
    expect(decide({ modulesRead: "ready", walletCanCall: "verified" })).toEqual({ kind: "direct" });
  });
});

describe("decideWriteSurface (S2 table)", () => {
  it("row 1: a disconnected wallet is disabled", () => {
    expect(decide({ walletConnected: false, walletCanCall: "verified" })).toEqual({ kind: "disabled", reason: "wallet_disconnected" });
  });

  it("row 2: an unresolved module is disabled", () => {
    expect(decide({ moduleResolved: false, walletCanCall: "verified" })).toEqual({ kind: "disabled", reason: "module_unresolved" });
  });

  it("row 3: a registered timelock sends registry/param writes to a proposal, never direct", () => {
    expect(decide({ registryTimelockGate: "timelock-required", walletCanCall: "verified", governorPresent: true })).toEqual({ kind: "proposal" });
  });

  it("row 3: a registered timelock without a governor is disabled", () => {
    expect(decide({ registryTimelockGate: "timelock-required", walletCanCall: "verified", governorPresent: false })).toEqual({
      kind: "disabled",
      reason: "timelock_without_governor",
    });
  });

  it("row 4: an immediate grant writes directly", () => {
    expect(decide({ walletCanCall: "verified" })).toEqual({ kind: "direct" });
    expect(decide({ walletCanCall: "verified", governorPresent: true, executorCanCall: "verified" })).toEqual({ kind: "direct" });
  });

  it("row 5: a delayed grant is disabled with the SHI-305 wording", () => {
    expect(decide({ walletCanCall: "delayed", governorPresent: true, executorCanCall: "verified" })).toEqual({
      kind: "disabled",
      reason: "delayed_grant",
    });
  });

  it("row 6: a wallet that cannot call becomes a proposal when the timelock can execute the selector", () => {
    expect(decide({ governorPresent: true, executorCanCall: "verified" })).toEqual({ kind: "proposal" });
  });

  it("row 7 (F-01): Admin-managed wallet without the role is disabled with the role id", () => {
    expect(decide({ governorPresent: false, roleId: 16 })).toEqual({ kind: "disabled", reason: "needs_role", roleId: 16 });
    // A governor whose timelock cannot execute the selector offers no usable proposal either.
    expect(decide({ governorPresent: true, executorCanCall: "unauthorized", roleId: 3 })).toEqual({
      kind: "disabled",
      reason: "needs_role",
      roleId: 3,
    });
  });

  it("row 7: falls back to the generic function-role reason when the role id is unreadable", () => {
    expect(decide({ governorPresent: false })).toEqual({ kind: "disabled", reason: "needs_function_role" });
  });

  it("row 8: unknown reads show checking, unavailable reads fail closed", () => {
    expect(decide({ walletCanCall: "unknown" })).toEqual({ kind: "disabled", reason: "checking" });
    expect(decide({ walletCanCall: "unavailable" })).toEqual({ kind: "disabled", reason: "unverifiable" });
    expect(decide({ governorPresent: true, executorCanCall: "unknown" })).toEqual({ kind: "disabled", reason: "checking" });
    expect(decide({ governorPresent: true, executorCanCall: "unavailable" })).toEqual({ kind: "disabled", reason: "unverifiable" });
    expect(decide({ registryTimelockGate: "unknown", walletCanCall: "verified" })).toEqual({ kind: "disabled", reason: "checking" });
    expect(decide({ registryTimelockGate: "unavailable", walletCanCall: "verified" })).toEqual({ kind: "disabled", reason: "unverifiable" });
  });

  it("does not consult the executor when no governor is present", () => {
    expect(decide({ governorPresent: false, executorCanCall: "unknown", roleId: 5 })).toEqual({ kind: "disabled", reason: "needs_role", roleId: 5 });
  });
});
