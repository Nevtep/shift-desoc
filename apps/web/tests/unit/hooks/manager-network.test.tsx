import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { parseAbi } from "viem";

import { server } from "../server";

vi.unmock("wagmi");

const BASE_SEPOLIA = 84532;
const BASE = 8453;
const HASH = `0x${"ab".repeat(32)}`;
const CALL = { address: "0x00000000000000000000000000000000000000c1", abi: parseAbi(["function pause()"]), functionName: "pause" } as const;
const ENV = process.env;
const A = "0x00000000000000000000000000000000000000A1";
const B = "0x00000000000000000000000000000000000000b2";

/** A browser wallet that can be moved to another network or account. */
function fakeWallet(chainId: number) {
  const listeners = new Map<string, (value: unknown) => void>();
  const wallet = {
    chainId,
    accounts: [A],
    sent: [] as { from: string; to?: string }[][],
    /** The accounts that the site may use, the selected one first. */
    select(...accounts: string[]) {
      wallet.accounts = accounts;
      listeners.get("accountsChanged")?.(accounts);
    },
    move(next: number) {
      wallet.chainId = next;
      listeners.get("chainChanged")?.(`0x${next.toString(16)}`);
    },
    provider: {
      request: async ({ method, params }: { method: string; params?: unknown }) => {
        if (method === "eth_chainId") return `0x${wallet.chainId.toString(16)}`;
        if (method === "eth_accounts" || method === "eth_requestAccounts") return wallet.accounts;
        if (method === "wallet_requestPermissions") return [];
        if (method === "eth_sendTransaction") return wallet.sent.push(params as { from: string }[]), HASH;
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

describe("the deploy wizard and a wallet that changes network (SHI-353)", () => {
  const CONFIG = {
    communityName: "Shift Wizard Deployment",
    communityDescription: "Deployment from manager wizard",
    communityMetadataUri: "",
    treasuryVault: "0x1111111111111111111111111111111111111111",
    treasuryStableToken: "0x2222222222222222222222222222222222222222",
    supportedTokensCsv: "0x2222222222222222222222222222222222222222",
    authorityMode: "admin_managed" as const,
    founderWalletsCsv: "0x3333333333333333333333333333333333333333",
    initialTokenAmount: "100",
  };

  beforeEach(() => {
    process.env = { ...ENV, NEXT_PUBLIC_CHAIN_IDS: "84532" };
    localStorage.clear();
    // The node of the network, which only has to answer the balance of the wallet
    server.use(
      http.post("*", async ({ request }) => {
        const { id } = (await request.json()) as { id: number };
        return HttpResponse.json({ jsonrpc: "2.0", id, result: "0x8ac7230489e80000" });
      }),
    );
    vi.doMock("../../../lib/deploy/preflight", async () => ({
      ...(await vi.importActual<object>("../../../lib/deploy/preflight")),
      probeSharedInfra: async () => {
        const ready = { hasCode: true, abiProbePassed: true };
        const layers = ["governance", "verification", "economic", "commerce", "coordination"].map((layer) => [`${layer}LayerFactory`, ready]);
        return { addressesPresent: true, paramController: ready, communityRegistry: ready, ...Object.fromEntries(layers), isUsable: true };
      },
    }));
  });
  afterEach(() => {
    process.env = ENV;
    vi.doUnmock("../../../lib/deploy/preflight");
    vi.doUnmock("../../../lib/deploy/factory-step-executor");
    vi.unstubAllGlobals();
  });

  /** The wizard with the real wagmi. Its executor only creates one contract, or makes one call, after `beforeSend`. */
  async function wizard(walletChainId: number, beforeSend: (wallet: ReturnType<typeof fakeWallet>) => void = () => {}, sends: "creation" | "call" = "creation") {
    const wallet = fakeWallet(walletChainId);
    vi.stubGlobal("ethereum", wallet.provider);
    vi.resetModules();
    vi.doMock("../../../lib/deploy/factory-step-executor", () => ({
      createFactoryDeployStepExecutor:
        ({ deployContractAsync, writeContractAsync }: { deployContractAsync?: (args: object) => Promise<string>; writeContractAsync: (args: object) => Promise<string> }) =>
        async (step: string) => {
          if (step !== "PROVISION_TREASURY_SAFE") return {};
          if (!deployContractAsync) throw new Error("Wallet deploy client unavailable. Reconnect wallet and retry deployment.");
          beforeSend(wallet);
          if (sends === "call") return { txHashes: [await writeContractAsync({ ...CALL, gas: 21_000n })] };
          return { txHashes: [await deployContractAsync({ abi: [], bytecode: "0x6001", gas: 21_000n })] };
        },
    }));
    const [{ act, renderHook, waitFor }, wagmi, { ShiftProviders }, { useDeployWizard }] = await Promise.all([
      import("@testing-library/react"),
      import("wagmi"),
      import("../../../app/providers"),
      import("../../../hooks/useDeployWizard"),
    ]);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <ShiftProviders graphqlUrl="http://localhost:4000/graphql" apiBaseUrl="http://localhost:4000">
        {children}
      </ShiftProviders>
    );
    const { result } = renderHook(() => ({ account: wagmi.useAccount(), address: wagmi.useAccount().address?.toLowerCase(), connect: wagmi.useConnect(), wizard: useDeployWizard() }), { wrapper });
    await waitFor(() => expect(result.current?.connect.connectors.length).toBeGreaterThan(0));
    await act(async () => void (await result.current.connect.connectAsync({ connector: result.current.connect.connectors[0] })));
    await waitFor(() => expect(result.current.account.chainId).toBe(walletChainId));
    return {
      wallet,
      result,
      // The providers do not retry a query in tests, so whatever asked the wallet on connection has given up after this
      giveUp: () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 100)))),
      move: async (next: number) => {
        await act(async () => wallet.move(next));
        await waitFor(() => expect(result.current.account.chainId).toBe(next));
      },
      select: async (...accounts: string[]) => {
        await act(async () => wallet.select(...accounts));
        await waitFor(() => expect(result.current.address).toBe(accounts[0].toLowerCase()));
      },
      senders: () => wallet.sent.map(([tx]) => tx.from.toLowerCase()),
      run: () => act(async () => result.current.wizard.run(CONFIG)),
      resume: () => act(async () => result.current.wizard.run(CONFIG, result.current.wizard.session!)),
    };
  }

  it("deploys after the wallet switches to the network of the Manager, without connecting again", async () => {
    const w = await wizard(BASE);
    await w.giveUp();
    await w.move(BASE_SEPOLIA);
    await w.run();
    expect(w.result.current.wizard.error).toBeNull();
    expect(w.wallet.sent).toHaveLength(1);
    expect(w.result.current.wizard.session?.steps.find((step) => step.key === "PROVISION_TREASURY_SAFE")).toMatchObject({ status: "succeeded", txHashes: [HASH] });
  });

  it("does not start with the wallet on another network", async () => {
    const w = await wizard(BASE);
    await w.run();
    expect(w.result.current.wizard.session?.status).toBe("preflight-blocked");
    expect(w.wallet.sent).toEqual([]);
  });

  it("sends nothing when the wallet leaves the network during the run, and says which one to use", async () => {
    const w = await wizard(BASE_SEPOLIA, (wallet) => wallet.move(BASE));
    await w.run();
    expect(w.result.current.wizard.error).toMatch(/another network.*Base Sepolia.*[Nn]othing was sent/);
    expect(w.wallet.sent).toEqual([]);
  });

  describe.each(["creation", "call"] as const)("when the user selects another account before a %s", (sends) => {
    const otherAccount = new RegExp(`not using the account ${A}.*nothing was sent`, "i");

    it("sends from the account that started the run, with both accounts allowed", async () => {
      const w = await wizard(BASE_SEPOLIA, (wallet) => wallet.select(B, A), sends);
      await w.run();
      expect(w.result.current.address).toBe(B.toLowerCase());
      expect(w.result.current.wizard.error).toBeNull();
      expect(w.senders()).toEqual([A.toLowerCase()]);
    });

    it("sends nothing with only the other one allowed, names the account to select, and goes on with it", async () => {
      let first = true;
      const w = await wizard(BASE_SEPOLIA, (wallet) => void (first && wallet.select(B), (first = false)), sends);
      await w.run();
      expect(w.result.current.wizard.error).toMatch(otherAccount);
      expect(w.wallet.sent).toEqual([]);

      // With the other account the session does not go on, and stays as it was
      const stopped = w.result.current.wizard.session;
      await w.resume();
      expect(w.result.current.wizard.error).toMatch(otherAccount);
      expect(w.result.current.wizard.session).toEqual(stopped);
      expect(w.wallet.sent).toEqual([]);

      await w.select(A);
      await w.resume();
      expect(w.result.current.wizard.error).toBeNull();
      expect(w.senders()).toEqual([A.toLowerCase()]);
    });
  });

  it("resumes only with the account that started, also when the wallet allows both", async () => {
    const w = await wizard(BASE_SEPOLIA, (wallet) => wallet.select(B));
    await w.run();
    await w.select(B, A);
    await w.resume();
    expect(w.result.current.wizard.error).toContain(A);
    expect(w.wallet.sent).toEqual([]);
  });
});
