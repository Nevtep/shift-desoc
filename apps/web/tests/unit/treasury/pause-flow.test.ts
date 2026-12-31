import { describe, expect, it, vi } from "vitest";

import { PauseRevertedError, runPause } from "../../../lib/treasury/pause-flow";

describe("runPause", () => {
  it("waits for the receipt and only then refreshes the treasury state", async () => {
    const order: string[] = [];
    const hash = await runPause({
      write: async () => (order.push("write"), "0xabc" as const),
      waitForReceipt: async () => (order.push("receipt"), { status: "success" as const }),
      onConfirmed: async () => void order.push("invalidate"),
    });
    expect(hash).toBe("0xabc");
    expect(order).toEqual(["write", "receipt", "invalidate"]);
  });

  it("a reverted pause is an error and does not claim success", async () => {
    const onConfirmed = vi.fn();
    await expect(
      runPause({ write: async () => "0xabc", waitForReceipt: async () => ({ status: "reverted" as const }), onConfirmed })
    ).rejects.toBeInstanceOf(PauseRevertedError);
    expect(onConfirmed).toHaveBeenCalledTimes(1); // state is refreshed either way: the chain is the truth
  });
});
