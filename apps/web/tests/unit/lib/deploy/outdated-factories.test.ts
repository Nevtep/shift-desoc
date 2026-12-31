import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicClient } from "viem";

import { buildPreflightAssessment, estimateFunding, probeSharedInfra } from "../../../../lib/deploy/preflight";
import { LOCALE_COOKIE_KEY } from "../../../../lib/i18n";
import { currentFactoryCode } from "./factory-code";

const COORDINATION = "0x0000000000000000000000000000000000000125";

/** Chain where some factories run other code than the bundled one. */
async function assess(changed: Record<string, string>, stackDeployed = false) {
  const client = {
    getBytecode: vi.fn(async ({ address }: { address: string }) => changed[address] ?? currentFactoryCode[address] ?? "0x1234"),
    readContract: vi.fn(async () => 1n)
  } as unknown as PublicClient;
  return buildPreflightAssessment({
    walletConnected: true,
    chainId: 84532,
    supportedChainIds: [84532],
    sharedInfra: await probeSharedInfra(client, 84532),
    funding: estimateFunding({ estimatedTxCount: 1, estimatedGasPerTx: 1n, maxFeePerGasWei: 1n, currentBalanceWei: 10n }),
    stackDeployed
  }).blockingReasons;
}

describe("SHI-337: layer factories of the wizard's settings", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.cookie = `${LOCALE_COOKIE_KEY}=en`;
  });

  it("accepts the factories that run the bundled code, also when only the metadata differs", async () => {
    expect(await assess({})).toEqual([]);
    const other = currentFactoryCode[COORDINATION].replace(/(a2646970667358221220)[0-9a-f]{64}/, `$1${"ab".repeat(32)}`);
    expect(other).not.toBe(currentFactoryCode[COORDINATION]);
    expect(await assess({ [COORDINATION]: other })).toEqual([]);
  });

  it.each(Object.keys(currentFactoryCode))("stops before the first transaction when the factory at %s is from before a change", async (address) => {
    const code = currentFactoryCode[address];
    const reasons = await assess({ [address]: `${code.slice(0, 200)}${code.slice(200, 208) === "deadbeef" ? "feedbeef" : "deadbeef"}${code.slice(208)}` });
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toContain("NEXT_PUBLIC_");
  });

  it("names the outdated factories, in English and Spanish", async () => {
    const changed = { [COORDINATION]: "0x1234" };
    expect((await assess(changed))[0]).toMatch(/older version.*CoordinationLayerFactory/);
    document.cookie = `${LOCALE_COOKIE_KEY}=es`;
    expect((await assess(changed))[0]).toMatch(/versión anterior.*CoordinationLayerFactory/);
  });

  it("does not stop a deploy that already has its contracts and only continues", async () => {
    expect(await assess({ [COORDINATION]: "0x1234" }, true)).toEqual([]);
  });
});
