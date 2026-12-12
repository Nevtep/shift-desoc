import { describe, expect, it } from "vitest";

import { decodePolicyKind, buildPolicyId, groupPolicies, type PolicyRow } from "../../src/economy/treasury";

const hex = (s: string) => `0x${Buffer.from(s).toString("hex").padEnd(64, "0")}`;

describe("treasury policy projection", () => {
  it("decodes bytes32 policy kinds", () => {
    expect(decodePolicyKind(hex("TOKEN"))).toBe("token");
    expect(decodePolicyKind(hex("DEST"))).toBe("destination");
    expect(decodePolicyKind(hex("ADAPTER"))).toBe("vaultAdapter");
    expect(decodePolicyKind(hex("CAP_BPS"))).toBe("capBps");
    expect(decodePolicyKind(hex("OTHER"))).toBe("unknown");
  });

  it("builds a stable id and the last write wins per target", () => {
    expect(buildPolicyId(2, "token", "0xAB")).toBe("2:token:0xab");
    const rows: PolicyRow[] = [
      { kind: "token", target: "0xa", value: 1n },
      { kind: "capBps", target: "0xa", value: 2500n },
    ];
    const grouped = groupPolicies(rows);
    expect(grouped.token).toEqual([{ target: "0xa", value: 1n, enabled: true }]);
    expect(grouped.capBps).toEqual([{ target: "0xa", value: 2500n, enabled: true }]);
  });

  it("marks a zero value as disabled", () => {
    const grouped = groupPolicies([{ kind: "destination", target: "0xd", value: 0n }]);
    expect(grouped.destination[0].enabled).toBe(false);
  });
});
