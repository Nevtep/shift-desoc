import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ME = "0x00000000000000000000000000000000000000a1";
const ICM = "0x00000000000000000000000000000000000000b2";
// The manager that created the round; the community has since replaced it with ICM.
const ROUND_ICM = "0x00000000000000000000000000000000000000b9";
const REGISTRY = "0x00000000000000000000000000000000000000c1";
const USDC = "0x00000000000000000000000000000000000000d3";
const TERMS = `0x${"ab".repeat(32)}` as `0x${string}`;
const ZERO = "0x0000000000000000000000000000000000000000";

const w = vi.hoisted(() => ({
  walletChainId: 84532 as number | undefined,
  write: vi.fn(),
  simulate: vi.fn(),
  waitReceipt: vi.fn(),
  switchChain: vi.fn(),
  status: 1, // CohortRegistry.Status: NONE 0, OPEN 1, COLLECTING 2, ENDED 3, FAILED 4
  deadline: 4_000_000_000n,
  reads: [] as Array<{ address: string; functionName: string; args?: unknown[] }>,
}));

const readContract = vi.fn(async ({ address, functionName, args }: { address: string; functionName: string; args?: unknown[] }) => {
  w.reads.push({ address, functionName, args });
  switch (functionName) {
    case "investmentToken": return USDC;
    case "paused": return false;
    case "getRound": return [{ deadline: w.deadline }, ZERO, 0, false, 0n, 0n];
    case "getCohort": return { status: w.status, raised: 4_000_000n, targetAmount: 10_000_000n, termsHash: TERMS, manager: ROUND_ICM, id: args?.[0] };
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

import { useInvestRound } from "../../../hooks/useInvestments";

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
  w.status = 1;
  w.deadline = 4_000_000_000n;
  w.reads = [];
});

describe("useInvestRound", () => {
  it("simulates invest(cohortId, amount, termsHash, metadata) and is done only after the receipt is mined", async () => {
    const mined = deferred<{ status: string; logs: unknown[] }>();
    w.waitReceipt.mockReturnValue(mined.promise);
    const { result } = renderHook(() => useInvestRound(1, 2));
    await waitFor(() => expect(result.current.ready).toBe(true));

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.invest(5_000_000n);
    });
    await waitFor(() => expect(w.write).toHaveBeenCalledTimes(1));
    expect(w.simulate.mock.calls[0][0]).toMatchObject({ address: ROUND_ICM, functionName: "invest", args: [2n, 5_000_000n, TERMS, "0x"], account: ME });
    expect(result.current.status.kind).toBe("sending");
    await act(async () => {
      mined.resolve({ status: "success", logs: [] });
      await pending;
    });
    expect(result.current.status.kind).toBe("done");
  });

  it("SHI-333: reads whether the round takes money and how much is left below the target", async () => {
    const { result, unmount } = renderHook(() => useInvestRound(1, 2));
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.round).toEqual({ open: true, remaining: 6_000_000n });
    unmount();
    w.deadline = 1n;
    const late = renderHook(() => useInvestRound(1, 2));
    await waitFor(() => expect(late.result.current.ready).toBe(true));
    expect(late.result.current.round?.open).toBe(false);
    late.unmount();
    w.deadline = 4_000_000_000n;
    w.status = 2; // COLLECTING
    const closed = renderHook(() => useInvestRound(1, 2));
    await waitFor(() => expect(closed.result.current.ready).toBe(true));
    expect(closed.result.current.round?.open).toBe(false);
  });

  it("reads, approves and invests against the manager recorded on the cohort, not the community's current one", async () => {
    w.reads = [];
    const { result } = renderHook(() => useInvestRound(1, 2));
    await waitFor(() => expect(result.current.ready).toBe(true));
    const managerReads = w.reads.filter((r) => ["investmentToken", "paused", "getRound"].includes(r.functionName));
    expect(managerReads.map((r) => r.address)).toEqual([ROUND_ICM, ROUND_ICM, ROUND_ICM]);
    expect(w.reads.find((r) => r.functionName === "allowance")?.args).toEqual([ME, ROUND_ICM]);
    await act(async () => {
      await result.current.approve(5_000_000n);
    });
    expect(w.simulate.mock.calls[0][0]).toMatchObject({ address: USDC, functionName: "approve", args: [ROUND_ICM, 5_000_000n] });
  });

  it("reports awaiting_signature while the wallet prompt is open", async () => {
    const signed = deferred<string>();
    w.write.mockReturnValue(signed.promise);
    const { result } = renderHook(() => useInvestRound(1, 2));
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
    const { result } = renderHook(() => useInvestRound(1, 2));
    await waitFor(() => expect(result.current.ready).toBe(true));
    await act(async () => {
      await result.current.invest(5_000_000n);
    });
    expect(result.current.status).toEqual({ kind: "error", rejected: true });
  });

  it("reports an error, not done, when the receipt reverted", async () => {
    w.waitReceipt.mockResolvedValue({ status: "reverted", logs: [] });
    const { result } = renderHook(() => useInvestRound(1, 2));
    await waitFor(() => expect(result.current.ready).toBe(true));
    await act(async () => {
      await result.current.invest(5_000_000n);
    });
    expect(result.current.status.kind).toBe("error");
  });

  it("ignores a second invest while the first is pending", async () => {
    const mined = deferred<{ status: string; logs: unknown[] }>();
    w.waitReceipt.mockReturnValue(mined.promise);
    const { result } = renderHook(() => useInvestRound(1, 2));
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
    const { result } = renderHook(() => useInvestRound(1, 2));
    await waitFor(() => expect(result.current.ready).toBe(true));
    await act(async () => {
      await result.current.invest(5_000_000n);
    });
    expect(w.switchChain).toHaveBeenCalledWith({ chainId: 84532 });
    expect(w.write).not.toHaveBeenCalled();
    expect(result.current.status.kind).toBe("error");
  });

  it("drops the previous round's reads and status when the round changes", async () => {
    const gate = deferred<void>();
    const { result, rerender } = renderHook(({ id }) => useInvestRound(1, id), { initialProps: { id: 2 } });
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
