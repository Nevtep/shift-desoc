import { describe, expect, it } from "vitest";
import { encodeFunctionData } from "viem";

import { buildRevokeCall, canOfferRevoke, describeRevokeCall, explainRevokeRevert, REVOKE_ADMIN_CONFIG } from "./revoke";

describe("revoke engagement", () => {
  it("builds Engagements.revoke(engagementId) that encodes against the ABI", () => {
    const call = buildRevokeCall(7);
    expect(call).toEqual({ functionName: "revoke", args: [7n] });
    expect(() => encodeFunctionData({ abi: REVOKE_ADMIN_CONFIG.abi, functionName: "revoke", args: [7n] })).not.toThrow();
  });

  it("rejects invalid engagement ids", () => {
    expect(() => buildRevokeCall(0)).toThrow(/engagement/i);
    expect(() => buildRevokeCall(-1)).toThrow(/engagement/i);
  });

  it("only offers revoke for approved engagements", () => {
    expect(canOfferRevoke("APPROVED")).toBe(true);
    expect(canOfferRevoke("approved")).toBe(true);
    for (const s of ["PENDING", "REJECTED", "REVOKED", undefined]) expect(canOfferRevoke(s as never)).toBe(false);
  });

  it("describes the call and maps reverts", () => {
    expect(describeRevokeCall(buildRevokeCall(7))).toContain("engagement #7");
    expect(explainRevokeRevert({ shortMessage: "execution reverted: Action type is not revocable" })).toMatch(/not revocable/i);
    expect(explainRevokeRevert({ shortMessage: "execution reverted: Only approved engagements can be revoked" })).toMatch(/only approved/i);
    expect(explainRevokeRevert({ shortMessage: "User rejected the request" })).toMatch(/cancelled/i);
  });

  it("targets the Engagements module", () => {
    expect(REVOKE_ADMIN_CONFIG).toMatchObject({ moduleKey: "engagementsManager", targetId: "engagements", functions: ["revoke"] });
  });
});
