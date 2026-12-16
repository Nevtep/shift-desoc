import { act, renderHook, waitFor } from "@testing-library/react";
import { decodeFunctionData, erc20Abi, type Abi } from "viem";
import { beforeEach, describe, expect, it, vi } from "vitest";

import marketplaceArtifact from "../../../abis/Marketplace.json" assert { type: "json" };

const ME = "0x00000000000000000000000000000000000000a1";
const MARKET = "0x00000000000000000000000000000000000000b2";
const TOKEN = "0x00000000000000000000000000000000000000c1";
const USDC = "0x00000000000000000000000000000000000000d3";
const PRICE = 5_000_000n;

const w = vi.hoisted(() => ({
  chainId: 84532,
  walletChainId: 84532 as number | undefined,
  allowance: 0n,
  write: vi.fn(),
  simulate: vi.fn(),
  waitReceipt: vi.fn(),
  request: vi.fn(),
  switchChain: vi.fn(),
  batching: false,
}));

const readContract = vi.fn(async ({ functionName }: { functionName: string }) => {
  switch (functionName) {
    case "USDC": return USDC;
    case "decimals": return 6;
    case "symbol": return "CT";
    case "paused": return false;
    case "totalSupply": return 0n;
    case "maxSupply": return 10n ** 24n;
    case "communityActive": return true;
    case "getOffer": return { active: true };
    case "balanceOf": return 9_000_000n;
    case "allowance": return w.allowance;
    default: throw new Error(`unexpected read ${functionName}`);
  }
});
const publicClient = { readContract, simulateContract: w.simulate, waitForTransactionReceipt: w.waitReceipt };
const walletClient = { request: w.request };

vi.mock("wagmi", () => ({
  useChainId: () => w.chainId,
  useAccount: () => ({ status: "connected", address: ME, chainId: w.walletChainId }),
  usePublicClient: () => publicClient,
  useWalletClient: () => ({ data: walletClient }),
  useWriteContract: () => ({ writeContractAsync: w.write }),
  useSwitchChain: () => ({ switchChainAsync: w.switchChain }),
}));
vi.mock("../../../hooks/useCommunityModules", () => ({ useCommunityModules: () => ({ modules: { marketplace: MARKET, communityToken: TOKEN } }) }));

import { useCheckout } from "../../../hooks/useCheckout";

const market = marketplaceArtifact.abi as Abi;

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

async function ready() {
  const hook = renderHook(() => useCheckout({ communityId: 1, offerId: "3", price: PRICE }));
  await waitFor(() => expect(hook.result.current.ready).toBe(true));
  return hook;
}

beforeEach(() => {
  w.chainId = 84532;
  w.walletChainId = 84532;
  w.allowance = PRICE;
  w.batching = false;
  w.write.mockReset().mockResolvedValue("0xhash");
  w.simulate.mockReset().mockResolvedValue({ request: { simulated: true } });
  w.waitReceipt.mockReset().mockResolvedValue({ status: "success" });
  w.switchChain.mockReset().mockResolvedValue(undefined);
  w.request.mockReset().mockImplementation(async ({ method }: { method: string }) => {
    if (method === "wallet_getCapabilities") return w.batching ? { "0x14a34": { atomic: { status: "supported" } } } : {};
    if (method === "wallet_sendCalls") return { id: "0xbatch" };
    if (method === "wallet_getCallsStatus") return { status: 200, receipts: [{ status: "0x1" }] };
    throw new Error(`unexpected ${method}`);
  });
});

describe("useCheckout", () => {
  it("simulates and sends purchaseWithBacking(offerId, params, price), and is done only after the receipt is mined", async () => {
    const mined = deferred<{ status: string }>();
    w.waitReceipt.mockReturnValue(mined.promise);
    const { result } = await ready();

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.buy();
    });
    await waitFor(() => expect(w.write).toHaveBeenCalledTimes(1));
    expect(w.simulate.mock.calls[0][0]).toMatchObject({ address: MARKET, functionName: "purchaseWithBacking", args: [3n, "0x", PRICE], account: ME });
    expect(w.write.mock.calls[0][0]).toEqual({ simulated: true });
    expect(w.waitReceipt).toHaveBeenCalledWith({ hash: "0xhash" });
    expect(result.current.status.kind).toBe("sending");

    await act(async () => {
      mined.resolve({ status: "success" });
      await pending;
    });
    expect(result.current.status.kind).toBe("done");
  });

  it("reports awaiting_signature while the wallet prompt is open, then sending once it is signed", async () => {
    const signed = deferred<string>();
    w.write.mockReturnValue(signed.promise);
    const { result } = await ready();
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.buy();
    });
    await waitFor(() => expect(result.current.status.kind).toBe("awaiting_signature"));
    await act(async () => {
      signed.resolve("0xhash");
      await pending;
    });
    expect(result.current.status.kind).toBe("done");
  });

  it("reports a rejected wallet signature as the rejected error, not a failure", async () => {
    w.write.mockRejectedValue(Object.assign(new Error("x"), { name: "UserRejectedRequestError", shortMessage: "User rejected the request." }));
    const { result } = await ready();
    await act(async () => {
      await result.current.buy();
    });
    expect(result.current.status).toEqual({ kind: "error", key: "rejected" });
  });

  it("does not report a failed simulation that mentions rejection as a rejected signature", async () => {
    w.simulate.mockRejectedValue(Object.assign(new Error("x"), { shortMessage: "User rejected the request." }));
    const { result } = await ready();
    await act(async () => {
      await result.current.buy();
    });
    expect(result.current.status).toEqual({ kind: "error", key: "unknown" });
    expect(w.write).not.toHaveBeenCalled();
  });

  it("reports awaiting_signature while the approval is being signed", async () => {
    w.allowance = 0n;
    const signed = deferred<string>();
    w.write.mockReturnValue(signed.promise);
    const { result } = await ready();
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.approve();
    });
    await waitFor(() => expect(result.current.status.kind).toBe("awaiting_signature"));
    await act(async () => {
      signed.resolve("0xhash");
      await pending;
    });
  });

  it("does not report done when the receipt shows a revert", async () => {
    w.waitReceipt.mockResolvedValue({ status: "reverted" });
    const { result } = await ready();
    await act(async () => {
      await result.current.buy();
    });
    expect(result.current.status.kind).toBe("error");
  });

  it("ignores a second buy while the first is still pending", async () => {
    const mined = deferred<{ status: string }>();
    w.waitReceipt.mockReturnValue(mined.promise);
    const { result } = await ready();
    let first!: Promise<void>;
    act(() => {
      first = result.current.buy();
    });
    await waitFor(() => expect(w.write).toHaveBeenCalledTimes(1));
    await act(async () => {
      await result.current.buy();
    });
    expect(w.write).toHaveBeenCalledTimes(1);
    await act(async () => {
      mined.resolve({ status: "success" });
      await first;
    });
  });

  it("sends approve + purchase as one wallet_sendCalls and waits for wallet_getCallsStatus", async () => {
    w.batching = true;
    w.allowance = 0n;
    const { result } = await ready();
    await waitFor(() => expect(result.current.batching).toBe(true));
    await act(async () => {
      await result.current.buy();
    });
    const send = w.request.mock.calls.find(([a]) => a.method === "wallet_sendCalls")![0];
    const calls = send.params[0].calls as Array<{ to: string; data: `0x${string}` }>;
    expect(calls).toHaveLength(2);
    expect(calls[0].to).toBe(USDC);
    expect(decodeFunctionData({ abi: erc20Abi, data: calls[0].data })).toMatchObject({ functionName: "approve", args: [MARKET, PRICE] });
    expect(calls[1].to).toBe(MARKET);
    expect(decodeFunctionData({ abi: market, data: calls[1].data })).toMatchObject({ functionName: "purchaseWithBacking", args: [3n, "0x", PRICE] });
    expect(w.request.mock.calls.some(([a]) => a.method === "wallet_getCallsStatus" && a.params[0] === "0xbatch")).toBe(true);
    expect(w.write).not.toHaveBeenCalled();
    expect(result.current.status.kind).toBe("done");
  });

  it("stays out of done when the batch fails", async () => {
    w.batching = true;
    w.allowance = 0n;
    w.request.mockImplementation(async ({ method }: { method: string }) => {
      if (method === "wallet_getCapabilities") return { "0x14a34": { atomic: { status: "supported" } } };
      if (method === "wallet_sendCalls") return { id: "0xbatch" };
      return { status: 500 };
    });
    const { result } = await ready();
    await waitFor(() => expect(result.current.batching).toBe(true));
    await act(async () => {
      await result.current.buy();
    });
    expect(result.current.status.kind).toBe("error");
  });

  it("asks the wallet to switch when it is on another chain, and does not send if the switch fails", async () => {
    w.walletChainId = 1;
    w.switchChain.mockRejectedValue(new Error("User rejected the request"));
    const { result } = await ready();
    await act(async () => {
      await result.current.buy();
    });
    expect(w.switchChain).toHaveBeenCalledWith({ chainId: 84532 });
    expect(w.write).not.toHaveBeenCalled();
    expect(result.current.status).toEqual({ kind: "error", key: "rejected" });
  });

  it("switches and then continues when the wallet agrees", async () => {
    w.walletChainId = 1;
    const { result } = await ready();
    await act(async () => {
      await result.current.buy();
    });
    expect(w.switchChain).toHaveBeenCalledWith({ chainId: 84532 });
    expect(w.write).toHaveBeenCalledTimes(1);
    expect(result.current.status.kind).toBe("done");
  });
});
