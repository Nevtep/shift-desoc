import { getAddress } from "viem";
import { describe, expect, it, vi } from "vitest";

import { createTokenMetaReader, readBackingToken } from "../../../lib/treasury/token-meta";

const CT = getAddress("0x00000000000000000000000000000000000000c2");
const USDC = getAddress("0x00000000000000000000000000000000000000c1");

describe("token meta", () => {
  it("reads decimals and symbol once per token", async () => {
    const readContract = vi.fn(async ({ functionName }: { functionName: string }) => (functionName === "decimals" ? 6 : "USDC"));
    const read = createTokenMetaReader({ readContract });
    expect(await read(USDC)).toEqual({ decimals: 6, symbol: "USDC" });
    await read(USDC);
    expect(readContract).toHaveBeenCalledTimes(2);
  });
  it("is null (unknown) when decimals cannot be read, and keeps decimals when only the symbol fails", async () => {
    expect(await createTokenMetaReader({ readContract: async () => { throw new Error("x"); } })(USDC)).toBeNull();
    const onlyDecimals = createTokenMetaReader({ readContract: async ({ functionName }) => { if (functionName === "decimals") return 18; throw new Error("x"); } });
    expect(await onlyDecimals(USDC)).toEqual({ decimals: 18, symbol: null });
  });
  it("reads the backing token from CommunityToken.USDC()", async () => {
    expect(await readBackingToken({ readContract: async () => USDC }, CT)).toBe(USDC);
    expect(await readBackingToken({ readContract: async () => { throw new Error("x"); } }, CT)).toBeNull();
  });
});
