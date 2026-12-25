import { describe, expect, it } from "vitest";

import { classifySubmitError } from "../../../../lib/governance/direct-proposal-submit";

describe("direct proposal revert", () => {
  it("maps execution revert to recoverable error messaging", () => {
    const mapped = classifySubmitError(new Error("execution reverted: GovernorInvalidProposalLength"));
    expect(mapped.type).toBe("revert");
    expect(mapped.message).toMatch(/reverted/i);
  });
});

describe("direct proposal reverted receipt", () => {
  it("rejects instead of returning a creation/routing result when the mined receipt is reverted", async () => {
    const { createMockSubmitDeps } = await import("./direct-proposal-create.test-utils");
    const { submitDirectProposal } = await import("../../../../lib/governance/direct-proposal-submit");
    const deps = createMockSubmitDeps();
    (deps.publicClient.waitForTransactionReceipt as any).mockResolvedValue({ status: "reverted", logs: [] });

    const result = submitDirectProposal(deps as any);
    await expect(result).rejects.toThrow(/revert/i);
    expect(deps.submitLock.current).toBe(false);
  });
});
