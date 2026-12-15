import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ME = "0x00000000000000000000000000000000000000a1";
const ICM = "0x00000000000000000000000000000000000000b2";
const REGISTRY = "0x00000000000000000000000000000000000000c1";
const USDC = "0x00000000000000000000000000000000000000d3";
const TERMS = `0x${"ab".repeat(32)}` as `0x${string}`;

const w = vi.hoisted(() => ({
  walletChainId: 84532 as number | undefined,
  write: vi.fn(),
  simulate: vi.fn(),
  waitReceipt: vi.fn(),
  switchChain: vi.fn(),
  endAt: 0n,
}));

const readContract = vi.fn(async ({ functionName, args }: { functionName: string; args?: unknown[] }) => {
  switch (functionName) {
    case "investmentToken": return USDC;
    case "paused": return false;
    case "cohortPlan": return 1n;
    case "getCohort": return { active: true, endAt: w.endAt, termsHash: TERMS, id: args?.[0] };
    case "decimals": return 6;
    case "balanceOf": return 9_000_000n;
    case "allowance": return 9_000_000n;
    default: throw new Error(`unexpected read ${functionName}`);
  }
});
const publicClient = { readContract, simulateContract: w.simulate, waitForTransactionReceipt: w.waitReceipt };

vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => ({ status: "connected", address: ME, chainId: w.walletChainId }),
  usePublicClient: () => publicClient,
  useWriteContract: () => ({ writeContractAsync: w.write }),
  useSwitchChain: () => ({ switchChainAsync: w.switchChain }),
}));
vi.mock("../../../hooks/useCommunityModules", () => ({ useCommunityModules: () => ({ modules: { investmentCohortManager: ICM, cohortRegistry: REGISTRY } }) }));

import { useInvestCohort } from "../../../hooks/useInvestments";

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

beforeEach(() => {
  w.walletChainId = 84532;
  w.write.mockReset().mockResolvedValue("0xhash");
  w.simulate.mockReset().mockResolvedValue({ request: { simulated: true } });
  w.waitReceipt.mockReset().mockResolvedValue({ status: "success", logs: [] });
  w.switchChain.mockReset().mockResolvedValue(undefined);
});

describe("useInvestCohort", () => {
  it("simulates invest(cohortId, amount, termsHash, metadata) and is done only after the receipt is mined", async () => {
    const mined = deferred<{ status: string; logs: unknown[] }>();
    w.waitReceipt.mockReturnValue(mined.promise);
    const { result } = renderHook(() => useInvestCohort(1, 2));
    await waitFor(() => expect(result.current.ready).toBe(true));

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.invest(5_000_000n);
    });
    await waitFor(() => expect(w.write).toHaveBeenCalledTimes(1));
    expect(w.simulate.mock.calls[0][0]).toMatchObject({ address: ICM, functionName: "invest", args: [2n, 5_000_000n, TERMS, "0x"], account: ME });
    expect(result.current.status.kind).toBe("sending");
    await act(async () => {
      mined.resolve({ status: "success", logs: [] });
      await pending;
    });
    expect(result.current.status.kind).toBe("done");
  });

  it("reports awaiting_signature while the wallet prompt is open", async () => {
    const signed = deferred<string>();
    w.write.mockReturnValue(signed.promise);
    const { result } = renderHook(() => useInvestCohort(1, 2));
    await waitFor(() => expect(result.current.ready).toBe(true));
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.invest(5_000_000n);
    });
    await waitFor(() => expect(result.current.status.kind).toBe("awaiting_signature"));
    await act(async () => {
      signed.resolve("0xhash");
      await pending;
    });
    expect(result.current.status.kind).toBe("done");
  });

  it("flags a rejected wallet signature so the UI does not call it a failure", async () => {
    w.write.mockRejectedValue(Object.assign(new Error("x"), { name: "UserRejectedRequestError", shortMessage: "User rejected the request." }));
    const { result } = renderHook(() => useInvestCohort(1, 2));
    await waitFor(() => expect(result.current.ready).toBe(true));
    await act(async () => {
      await result.current.invest(5_000_000n);
    });
    expect(result.current.status).toEqual({ kind: "error", rejected: true });
  });

  it("reports an error, not done, when the receipt reverted", async () => {
    w.waitReceipt.mockResolvedValue({ status: "reverted", logs: [] });
    const { result } = renderHook(() => useInvestCohort(1, 2));
    await waitFor(() => expect(result.current.ready).toBe(true));
    await act(async () => {
      await result.current.invest(5_000_000n);
    });
    expect(result.current.status.kind).toBe("error");
  });

  it("ignores a second invest while the first is pending", async () => {
    const mined = deferred<{ status: string; logs: unknown[] }>();
    w.waitReceipt.mockReturnValue(mined.promise);
    const { result } = renderHook(() => useInvestCohort(1, 2));
    await waitFor(() => expect(result.current.ready).toBe(true));
    let first!: Promise<void>;
    act(() => {
      first = result.current.invest(5_000_000n);
    });
    await waitFor(() => expect(w.write).toHaveBeenCalledTimes(1));
    await act(async () => {
      await result.current.invest(5_000_000n);
    });
    expect(w.write).toHaveBeenCalledTimes(1);
    await act(async () => {
      mined.resolve({ status: "success", logs: [] });
      await first;
    });
  });

  it("asks the wallet to switch chain first and does not send when it refuses", async () => {
    w.walletChainId = 1;
    w.switchChain.mockRejectedValue(new Error("User rejected"));
    const { result } = renderHook(() => useInvestCohort(1, 2));
    await waitFor(() => expect(result.current.ready).toBe(true));
    await act(async () => {
      await result.current.invest(5_000_000n);
    });
    expect(w.switchChain).toHaveBeenCalledWith({ chainId: 84532 });
    expect(w.write).not.toHaveBeenCalled();
    expect(result.current.status.kind).toBe("error");
  });

  it("drops the previous cohort's reads and status when the cohort changes", async () => {
    const gate = deferred<void>();
    const { result, rerender } = renderHook(({ id }) => useInvestCohort(1, id), { initialProps: { id: 2 } });
    await waitFor(() => expect(result.current.ready).toBe(true));
    w.waitReceipt.mockResolvedValue({ status: "reverted", logs: [] });
    await act(async () => {
      await result.current.invest(1n);
    });
    expect(result.current.status.kind).toBe("error");
    readContract.mockImplementationOnce(async () => {
      await gate.promise;
      return USDC;
    });
    rerender({ id: 3 });
    expect(result.current.ready).toBe(false);
    expect(result.current.status.kind).toBe("idle");
    gate.resolve();
  });
});
