import { describe, expect, it } from "vitest";
import { getAddress } from "viem";

import { readSafeBalances } from "../../../lib/treasury/balances";

const SAFE = getAddress("0x00000000000000000000000000000000000000a1");
const USDC = getAddress("0x00000000000000000000000000000000000000c1");
const CT = getAddress("0x00000000000000000000000000000000000000c2");
const BROKEN = getAddress("0x00000000000000000000000000000000000000c3");

const client = {
  async readContract({ address: raw, functionName, args }: { address: string; functionName: string; args?: readonly unknown[] }) {
    const address = getAddress(raw);
    if (functionName === "USDC" && address === CT) return USDC;
    if (address === BROKEN) throw new Error("not a token");
    if (functionName === "balanceOf") {
      expect(args).toEqual([SAFE]);
      return address === USDC ? 1_500_000n : 0n;
    }
    if (functionName === "decimals") return 6;
    return address === USDC ? "USDC" : "CT";
  },
};

describe("Safe balances read on chain (SHI-247)", () => {
  it("reads balanceOf(safe) for the known tokens plus the community and backing token, deduped", async () => {
    const rows = await readSafeBalances(client, { safe: SAFE, communityToken: CT, tokens: [USDC.toLowerCase(), "not-an-address"] });
    expect(rows).toEqual([
      { token: USDC.toLowerCase(), symbol: "USDC", decimals: 6, balance: 1_500_000n },
      { token: CT, symbol: "CT", decimals: 6, balance: 0n },
    ]);
  });

  it("reports an unreadable balance as unknown, never as zero", async () => {
    const rows = await readSafeBalances(client, { safe: SAFE, communityToken: null, tokens: [BROKEN] });
    expect(rows).toEqual([{ token: BROKEN, symbol: null, decimals: null, balance: null }]);
  });

  it("ignores the zero address", async () => {
    expect(await readSafeBalances(client, { safe: SAFE, communityToken: null, tokens: ["0x0000000000000000000000000000000000000000"] })).toEqual([]);
  });
});
