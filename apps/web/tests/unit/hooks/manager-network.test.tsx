import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseAbi } from "viem";

vi.unmock("wagmi");

const BASE_SEPOLIA = 84532;
const BASE = 8453;
const HASH = `0x${"ab".repeat(32)}`;
const CALL = { address: "0x00000000000000000000000000000000000000c1", abi: parseAbi(["function pause()"]), functionName: "pause" } as const;
const ENV = process.env;

/** A browser wallet that can be moved to another network. */
function fakeWallet(chainId: number) {
  const listeners = new Map<string, (value: unknown) => void>();
  const wallet = {
    chainId,
    sent: [] as unknown[],
    move(next: number) {
      wallet.chainId = next;
      listeners.get("chainChanged")?.(`0x${next.toString(16)}`);
    },
    provider: {
      request: async ({ method, params }: { method: string; params?: unknown }) => {
        if (method === "eth_chainId") return `0x${wallet.chainId.toString(16)}`;
        if (method === "eth_accounts" || method === "eth_requestAccounts") return ["0x00000000000000000000000000000000000000A1"];
        if (method === "wallet_requestPermissions") return [];
        if (method === "eth_sendTransaction") return wallet.sent.push(params), HASH;
        throw new Error(`unexpected ${method}`);
      },
      on: (event: string, listener: (value: unknown) => void) => void listeners.set(event, listener),
      removeListener: () => {},
    },
  };
  return wallet;
}

/** The Manager as a build with these networks would start it: its providers, the real wagmi and the wallet of the browser. */
async function manager(chainIds: string, walletChainId: number) {
  process.env.NEXT_PUBLIC_CHAIN_IDS = chainIds;
  const wallet = fakeWallet(walletChainId);
  vi.stubGlobal("ethereum", wallet.provider);
  vi.resetModules();
  const [{ act, renderHook, waitFor }, wagmi, { ShiftProviders }, { useWriteContract }, { useNativeCurrency }] = await Promise.all([
    import("@testing-library/react"),
    import("wagmi"),
    import("../../../app/providers"),
    import("../../../hooks/useWriteContract"),
    import("../../../hooks/useJuryDraw"),
  ]);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ShiftProviders graphqlUrl="http://localhost:4000/graphql" apiBaseUrl="http://localhost:4000">
      {children}
    </ShiftProviders>
  );
  const { result } = renderHook(
    () => ({
      chainId: wagmi.useChainId(),
      reads: wagmi.usePublicClient()?.chain.id,
      account: wagmi.useAccount(),
      connect: wagmi.useConnect(),
      write: useWriteContract(),
      currency: useNativeCurrency(),
    }),
    { wrapper },
  );
  await waitFor(() => expect(result.current?.connect.connectors.length).toBeGreaterThan(0));
  await act(async () => void (await result.current.connect.connectAsync({ connector: result.current.connect.connectors[0] })));
  await waitFor(() => expect(result.current.account.chainId).toBe(walletChainId));
  return {
    wallet,
    result,
    move: async (next: number) => {
      await act(async () => wallet.move(next));
      await waitFor(() => expect(result.current.account.chainId).toBe(next));
    },
    write: async (request: object = {}) => {
      let outcome: unknown;
      await act(async () => {
        outcome = await result.current.write.writeContractAsync({ ...CALL, ...request } as never).catch(String);
      });
      return outcome;
    },
  };
}

describe("one network for reads, simulations and writes (SHI-349)", () => {
  beforeEach(() => {
    process.env = { ...ENV };
    localStorage.clear();
  });
  afterEach(() => {
    process.env = ENV;
    vi.unstubAllGlobals();
  });

  describe.each(["84532,8453", "8453,84532"])("with NEXT_PUBLIC_CHAIN_IDS=%s", (chainIds) => {
    it("stays on the network of the addresses and sends nothing from a wallet on the other one", async () => {
      const m = await manager(chainIds, BASE);
      expect(m.result.current).toMatchObject({ chainId: BASE_SEPOLIA, reads: BASE_SEPOLIA, currency: { symbol: "ETH" } });
      expect(await m.write()).toMatch(/another network.*Base Sepolia.*[Nn]othing was sent/);
      expect(m.wallet.sent).toEqual([]);
    });

    it("does not follow a wallet that changes network after connecting", async () => {
      const m = await manager(chainIds, BASE_SEPOLIA);
      expect(await m.write()).toBe(HASH);
      await m.move(BASE);
      expect(m.result.current).toMatchObject({ chainId: BASE_SEPOLIA, reads: BASE_SEPOLIA });
      expect(await m.write()).toMatch(/another network.*Base Sepolia/);
      expect(m.wallet.sent).toHaveLength(1);
      await m.move(BASE_SEPOLIA);
      expect(await m.write()).toBe(HASH);
    });
  });

  it("ignores the network that an earlier version of the Manager remembered", async () => {
    localStorage.setItem("wagmi.store", JSON.stringify({ state: { connections: { __type: "Map", value: [] }, chainId: BASE, current: null }, version: 2 }));
    const m = await manager("84532,8453", BASE);
    expect(m.result.current).toMatchObject({ chainId: BASE_SEPOLIA, reads: BASE_SEPOLIA });
  });

  it.each([BASE, BASE_SEPOLIA])("refuses a request for another network, with the wallet on %s", async (walletChainId) => {
    const m = await manager("84532,8453", walletChainId);
    expect(await m.write({ chainId: BASE })).toMatch(/for Base\b.*Manager uses Base Sepolia.*[Nn]othing was sent/);
    expect(m.wallet.sent).toEqual([]);
  });

  it("does not let an empty network of a request send wherever the wallet is", async () => {
    const m = await manager("84532,8453", BASE);
    expect(await m.write({ chainId: undefined })).toMatch(/another network.*Base Sepolia/);
    expect(m.wallet.sent).toEqual([]);
  });
});
