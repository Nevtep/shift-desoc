import { describe, expect, it } from "vitest";

import { txExplorerUrl } from "../../../../lib/engagements/explorer";

describe("txExplorerUrl", () => {
  it("uses the registry explorer per chain", () => {
    expect(txExplorerUrl(8453, "0x1")).toBe("https://basescan.org/tx/0x1");
    expect(txExplorerUrl(84532, "0x1")).toBe("https://sepolia.basescan.org/tx/0x1");
  });

  it("falls back to the default chain explorer for unknown chains", () => {
    expect(txExplorerUrl(42, "0x1")).toBe("https://sepolia.basescan.org/tx/0x1");
  });
});
