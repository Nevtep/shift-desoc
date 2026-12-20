import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import networks from "../../../../../../config/networks.json";

const REGISTRY = "0x1111111111111111111111111111111111111111";
const SAFE = "0x2222222222222222222222222222222222222222";
const ENV = process.env;

/** Everything is read again, as a new build of the Manager would do with these variables. */
async function managerWith(env: Record<string, string>) {
  process.env = { ...ENV, NEXT_PUBLIC_COMMUNITY_REGISTRY: REGISTRY, ...env };
  vi.resetModules();
  const [chains, contracts, safe, i18n, overview, jury, shared] = await Promise.all([
    import("../../../../lib/chains/registry"),
    import("../../../../lib/contracts"),
    import("../../../../lib/treasury/safe-wallet-link"),
    import("../../../../lib/i18n"),
    import("../../../../hooks/useCommunityOverview"),
    import("../../../../lib/deploy/jury-randomness"),
    import("@shift/shared"),
  ]);
  const wagmi = shared.createShiftConfig({ env: shared.getEnv(), chainId: chains.getDefaultChainId() });
  return { chains, contracts, safe, i18n, overview, jury, shared, wagmi };
}

describe("the network of the Manager (SHI-349)", () => {
  beforeEach(() => {
    process.env = { ...ENV };
  });
  afterEach(() => {
    process.env = ENV;
  });

  it("starts on Arbitrum Sepolia with variables only", async () => {
    const m = await managerWith({ NEXT_PUBLIC_CHAIN_IDS: "421614", NEXT_PUBLIC_RPC_ARBITRUM_SEPOLIA: "https://arb.invalid/key" });
    const id = m.chains.getDefaultChainId();
    expect(id).toBe(421614);
    expect(m.chains.getChainName(id)).toBe("Arbitrum Sepolia");
    expect(m.chains.txExplorerUrl(id, "0xabc")).toBe("https://sepolia.arbiscan.io/tx/0xabc");
    expect(m.chains.getStableTokenOptions(id)).toEqual([
      { label: "USDC (Arbitrum Sepolia)", address: "0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d" },
    ]);
    expect(m.wagmi.chains.map((chain) => [chain.id, chain.nativeCurrency.symbol])).toEqual([[421614, "ETH"]]);
    expect(m.wagmi.getClient().transport.url).toBe("https://arb.invalid/key");
    expect(m.contracts.getContractAddress("communityRegistry", id)).toBe(REGISTRY);
    expect(m.contracts.getContractAddress("communityRegistry")).toBe(REGISTRY);
    // The addresses of the variables belong to one network
    expect(() => m.contracts.getContractAddress("communityRegistry", 84532)).toThrow("Unsupported chain. Switch to Arbitrum Sepolia.");
    expect(m.jury.juryVrfNetwork(id)).toEqual({ wrapper: "0x29576aB8152A09b9DC634804e4aDE73dA1f3a3CC", confirmations: 100 });
    // Safe{Wallet} does not serve it
    expect(m.safe.safeWalletUrl(id, SAFE)).toBeNull();
    expect(m.i18n.getI18n("en").wizard.errors.chainMismatch).toBe("Your wallet is on another network. Switch to Arbitrum Sepolia and use Resume.");
    expect(m.i18n.getI18n("es").wizard.errors.chainMismatch).toContain("Cambia a Arbitrum Sepolia");
    const header = m.overview.buildOverviewHeaderState({ communityId: 1, displayName: "C", health: "synced", canEdit: false });
    expect(header).toMatchObject({ network: "Arbitrum Sepolia", environment: "staging" });
  });

  it("stays on Base Sepolia, with the same texts, when nothing is set", async () => {
    const m = await managerWith({ NEXT_PUBLIC_CHAIN_IDS: "" });
    expect(m.wagmi.chains.map((chain) => chain.id)).toEqual([84532]);
    expect(m.contracts.getContractAddress("communityRegistry", 84532)).toBe(REGISTRY);
    expect(() => m.contracts.getContractAddress("communityRegistry", 421614)).toThrow("Unsupported chain. Switch to Base Sepolia.");
    expect(m.safe.safeWalletUrl(84532, SAFE)).toBe(`https://app.safe.global/home?safe=basesep:${SAFE}`);
    expect(m.i18n.getI18n("en").wizard.errors.chainMismatch).toBe("Your wallet is on another network. Switch to Base Sepolia and use Resume.");
    const header = m.overview.buildOverviewHeaderState({ communityId: 1, displayName: "C", health: "synced", canEdit: false });
    expect(header).toMatchObject({ network: "Base Sepolia", environment: "staging" });
  });

  it("refuses an unknown network, and Arbitrum One unless the environment lists it", async () => {
    await expect(managerWith({ NEXT_PUBLIC_CHAIN_IDS: "137" })).rejects.toThrow(/unknown chain id "137"/);
    const m = await managerWith({ NEXT_PUBLIC_CHAIN_IDS: "421614" });
    expect(() => m.chains.assertChainEnabled(42161)).toThrow(/not enabled/);
    const one = await managerWith({ NEXT_PUBLIC_CHAIN_IDS: "42161" });
    expect(one.chains.assertChainEnabled(42161)).toMatchObject({ name: "Arbitrum One", isProduction: true });
    expect(one.overview.buildOverviewHeaderState({ communityId: 1, displayName: "C", health: "synced", canEdit: false }).environment).toBe("production");
  });

  it("never applies the addresses of the variables to a production network because of the order of the list", async () => {
    for (const ids of ["84532,8453", "8453,84532"]) {
      const m = await managerWith({ NEXT_PUBLIC_CHAIN_IDS: ids });
      expect(m.chains.getDefaultChainId()).toBe(84532);
      expect(m.wagmi.chains.map((chain) => chain.id)).toEqual([84532]);
      expect(m.contracts.getContractAddress("communityRegistry", 84532)).toBe(REGISTRY);
      expect(() => m.contracts.getContractAddress("communityRegistry", 8453)).toThrow("Unsupported chain. Switch to Base Sepolia.");
    }
    await expect(managerWith({ NEXT_PUBLIC_CHAIN_IDS: "8453,42161" })).rejects.toThrow(/only one production network/);
    const alone = await managerWith({ NEXT_PUBLIC_CHAIN_IDS: "8453" });
    expect(alone.contracts.getContractAddress("communityRegistry", 8453)).toBe(REGISTRY);
  });

  it("stops on a malformed RPC address of a network in use, and ignores the others", async () => {
    const m = await managerWith({ NEXT_PUBLIC_CHAIN_IDS: "84532", RPC_SEPOLIA: "not a url", NEXT_PUBLIC_RPC_ETHEREUM: "x" });
    expect(m.wagmi.chains.map((chain) => chain.id)).toEqual([84532]);
    for (const variable of ["RPC_SEPOLIA", "NEXT_PUBLIC_RPC_SEPOLIA"]) {
      await expect(managerWith({ NEXT_PUBLIC_CHAIN_IDS: "11155111", [variable]: "not a url" })).rejects.toThrow(`${variable} is not a valid URL`);
    }
  });

  it("gives every network of the list a wallet definition that agrees with it, and its own RPC variables", async () => {
    for (const network of Object.values(networks.networks)) {
      const client = `NEXT_PUBLIC_${network.rpcEnv}`;
      const m = await managerWith({ NEXT_PUBLIC_CHAIN_IDS: String(network.id), [client]: "https://client.invalid/" });
      const [chain] = m.wagmi.chains;
      expect(chain.id).toBe(network.id);
      expect(chain.nativeCurrency.symbol).toBe(network.nativeCurrency.symbol);
      expect(chain.blockExplorers?.default.url).toBe(network.explorer);
      expect(chain.contracts?.multicall3).toBeDefined();
      expect(m.shared.getEnv()).toHaveProperty(client, "https://client.invalid/");
      expect(m.wagmi.getClient().transport.url).toBe("https://client.invalid/");
    }
  });
});
