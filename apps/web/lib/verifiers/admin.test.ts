import { describe, expect, it } from "vitest";

import {
  buildVerifierCall,
  computeVerifierDiff,
  describeVerifierCall,
  explainVerifierRevert,
  panelShortfall,
  parseAddressInput,
  validateReason
} from "./admin";

const A = "0x" + "a".repeat(40);
const B = "0x" + "b".repeat(40);
const C = "0x" + "c".repeat(40);
const D = "0x" + "d".repeat(40);

describe("parseAddressInput", () => {
  it("accepts one address per line or CSV and lowercases them", () => {
    const res = parseAddressInput(`${A.toUpperCase().replace("0X", "0x")}\n${B}, ${C}`, { existing: new Set(), banned: new Set() });
    expect(res.entries.map((e) => [e.address, e.status])).toEqual([
      [A, "ok"],
      [B, "ok"],
      [C, "ok"]
    ]);
  });

  it("flags invalid, duplicate, already-verifier and banned addresses", () => {
    const res = parseAddressInput(`nope\n${A}\n${A}\n${B}\n${C}`, { existing: new Set([B]), banned: new Set([C]) });
    expect(res.entries.map((e) => e.status)).toEqual(["invalid", "ok", "duplicate", "already_verifier", "banned"]);
    expect(res.okAddresses).toEqual([A]);
  });

  it("ignores blank tokens", () => {
    expect(parseAddressInput(" \n,, \n", { existing: new Set(), banned: new Set() }).entries).toEqual([]);
  });
});

describe("computeVerifierDiff", () => {
  const current = [
    { address: A, power: 100n },
    { address: B, power: 100n },
    { address: C, power: 50n }
  ];

  it("marks added, changed, removed and unchanged rows with before/after totals", () => {
    const diff = computeVerifierDiff(current, [
      { address: A, power: 100n }, // unchanged
      { address: B, power: 300n }, // changed
      { address: D, power: 10n } //  added; C is dropped => removed
    ]);
    const byAddr = Object.fromEntries(diff.rows.map((r) => [r.address, r]));
    expect(byAddr[A]).toMatchObject({ kind: "unchanged", oldPower: 100n, newPower: 100n });
    expect(byAddr[B]).toMatchObject({ kind: "changed", oldPower: 100n, newPower: 300n });
    expect(byAddr[C]).toMatchObject({ kind: "removed", oldPower: 50n, newPower: 0n });
    expect(byAddr[D]).toMatchObject({ kind: "added", oldPower: 0n, newPower: 10n });
    expect(diff.totalBefore).toBe(250n);
    expect(diff.totalAfter).toBe(410n);
    expect(diff.removed).toEqual([C]);
    expect(diff.hasChanges).toBe(true);
    expect(diff.resultingCount).toBe(3);
  });

  it("reports no changes when the desired set equals the current one", () => {
    const diff = computeVerifierDiff(current, current);
    expect(diff.hasChanges).toBe(false);
    expect(diff.removed).toEqual([]);
  });
});

describe("panelShortfall", () => {
  it("returns the required size when fewer eligible verifiers remain", () => {
    expect(panelShortfall(2, 3)).toBe(3);
    expect(panelShortfall(3, 3)).toBeNull();
    expect(panelShortfall(0, null)).toBeNull();
  });
});

describe("validateReason", () => {
  it("requires a non-empty reason", () => {
    expect(validateReason("  ")).toBe("required");
    expect(validateReason("bafybeigdyrzt")).toBeNull();
  });
  it("caps the length so the event stays small", () => {
    expect(validateReason("x".repeat(201))).toBe("too_long");
  });
});

describe("buildVerifierCall", () => {
  it("builds setVerifierSet with parallel arrays and rejects empty sets or zero weights", () => {
    expect(buildVerifierCall({ kind: "setSet", set: [{ address: A, power: 5n }, { address: B, power: 7n }], reason: "r" })).toEqual({
      functionName: "setVerifierSet",
      args: [[A, B], [5n, 7n], "r"]
    });
    expect(() => buildVerifierCall({ kind: "setSet", set: [], reason: "r" })).toThrow(/at least one/i);
    expect(() => buildVerifierCall({ kind: "setSet", set: [{ address: A, power: 0n }], reason: "r" })).toThrow(/greater than zero/i);
    const repeated = [{ address: A, power: 1n }, { address: A.toUpperCase().replace("0X", "0x"), power: 2n }];
    expect(() => buildVerifierCall({ kind: "setSet", set: repeated, reason: "r" })).toThrow(/must not repeat/i);
  });

  it("builds adjust, revoke (adjust to 0), ban and unban", () => {
    expect(buildVerifierCall({ kind: "adjust", address: A, power: 9n, reason: "r" })).toEqual({
      functionName: "adjustVerifierPower",
      args: [A, 9n, "r"]
    });
    expect(buildVerifierCall({ kind: "revoke", address: A, reason: "r" })).toEqual({
      functionName: "adjustVerifierPower",
      args: [A, 0n, "r"]
    });
    expect(buildVerifierCall({ kind: "ban", addresses: [A, B], reason: "r" })).toEqual({
      functionName: "banVerifiers",
      args: [[A, B], "r"]
    });
    expect(buildVerifierCall({ kind: "unban", address: A, reason: "r" })).toEqual({
      functionName: "unbanVerifier",
      args: [A, "r"]
    });
  });
});

describe("explainVerifierRevert", () => {
  it("explains cancelled wallets and strips the revert prefix", () => {
    expect(explainVerifierRevert({ shortMessage: "User rejected the request." })).toMatch(/cancelled/i);
    expect(explainVerifierRevert(new Error("execution reverted: Banned verifier"))).toBe("Banned verifier");
    expect(explainVerifierRevert(new Error("AccessManagedUnauthorized(0xabc)"))).toMatch(/not authorized/i);
  });
});

describe("describeVerifierCall", () => {
  const A = "0x" + "a".repeat(40);
  const B = "0x" + "b".repeat(40);

  it("encodes every canonical call against the VerifierElection ABI", async () => {
    const { encodeFunctionData } = await import("viem");
    const { COMMUNITY_MODULE_ABIS } = await import("../../hooks/useCommunityModules");
    const calls = [
      buildVerifierCall({ kind: "setSet", set: [{ address: A, power: 5n }], reason: "r" }),
      buildVerifierCall({ kind: "adjust", address: A, power: 7n, reason: "r" }),
      buildVerifierCall({ kind: "ban", addresses: [A, B], reason: "r" }),
      buildVerifierCall({ kind: "unban", address: A, reason: "r" })
    ];
    for (const call of calls) {
      expect(() =>
        encodeFunctionData({ abi: COMMUNITY_MODULE_ABIS.verifierElection, functionName: call.functionName, args: call.args as never })
      ).not.toThrow();
    }
  });

  it("warns that setVerifierSet replaces the whole set and lists the diff", () => {
    const diff = computeVerifierDiff([{ address: A, power: 1n }], [{ address: B, power: 2n }]);
    const text = describeVerifierCall(
      buildVerifierCall({ kind: "setSet", set: [{ address: B, power: 2n }], reason: "rotate" }),
      diff
    );
    expect(text).toContain("Replace the whole verifier set");
    expect(text).toContain("Added: 0xbbbb");
    expect(text).toContain("Removed: 0xaaaa");
    expect(text).toContain("Reason: rotate");
  });

  it("describes adjust, revoke, ban and unban", () => {
    expect(describeVerifierCall(buildVerifierCall({ kind: "adjust", address: A, power: 9n, reason: "x" }))).toContain("Set voting power of 0xaaaa");
    expect(describeVerifierCall(buildVerifierCall({ kind: "revoke", address: A, reason: "x" }))).toContain("Revoke voting power");
    expect(describeVerifierCall(buildVerifierCall({ kind: "ban", addresses: [A, B], reason: "x" }))).toContain("Ban 2 verifiers");
    expect(describeVerifierCall(buildVerifierCall({ kind: "unban", address: A, reason: "x" }))).toContain("Unban verifier 0xaaaa");
  });
});
