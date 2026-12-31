import { keccak256, stringToBytes } from "viem";
import { describe, expect, it, vi } from "vitest";

import { WORK_OFFERS_KEY, readExtensionModule } from "../../../lib/community-extension-modules";

const REGISTRY = "0x1000000000000000000000000000000000000001";
const OFFERS = "0x1000000000000000000000000000000000000038";

describe("extension modules (SHI-337)", () => {
  it("reads the module registered under the key the deploy uses", async () => {
    const readContract = vi.fn().mockResolvedValue(OFFERS);
    await expect(readExtensionModule({ readContract }, REGISTRY, 7, WORK_OFFERS_KEY)).resolves.toBe(OFFERS);
    expect(readContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: REGISTRY, functionName: "extensionModules", args: [7n, keccak256(stringToBytes("workOffers"))] })
    );
  });

  it("tells a community without the module apart from a failed read", async () => {
    const readContract = vi.fn().mockResolvedValueOnce("0x0000000000000000000000000000000000000000").mockRejectedValueOnce(new Error("rpc down"));
    await expect(readExtensionModule({ readContract }, REGISTRY, 7, WORK_OFFERS_KEY)).resolves.toBeUndefined();
    await expect(readExtensionModule({ readContract }, REGISTRY, 7, WORK_OFFERS_KEY)).rejects.toThrow("rpc down");
  });
});
