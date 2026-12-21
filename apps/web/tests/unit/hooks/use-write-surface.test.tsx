import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Abi } from "viem";

import catalogArtifact from "../../../abis/StoreCatalog.json" assert { type: "json" };
import { moduleCallDraftKey, parseCallDraft } from "../../../lib/admin/module-call";

const ME = "0x00000000000000000000000000000000000000a1";
const TIMELOCK = "0x00000000000000000000000000000000000000d4";
const GOVERNOR = "0x00000000000000000000000000000000000000e5";
const AM = "0x00000000000000000000000000000000000000a2";
const TOKEN = "0x00000000000000000000000000000000000000c1";
const ZERO = "0x0000000000000000000000000000000000000000";
const ABI = catalogArtifact.abi as Abi;

const net = {
  walletCanCall: [false, 0] as [boolean, number],
  timelockCanCall: [false, 0] as [boolean, number],
  role: 8n as bigint | Error,
  registryTimelock: ZERO as string | Error,
  registryAdmin: {} as Record<string, boolean>,
  modules: { storeCatalog: TOKEN, accessManager: AM } as Record<string, string>,
  connected: true,
  modulesError: false,
  modulesRefetch: vi.fn(),
};
const simulate = vi.fn();
const write = vi.fn();
const waitReceipt = vi.fn();
const readContract = vi.fn(async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
  if (functionName === "canCall") return args[0] === ME ? net.walletCanCall : net.timelockCanCall;
  if (functionName === "getTargetFunctionRole") {
    if (net.role instanceof Error) throw net.role;
    return net.role;
  }
  if (functionName === "communityAdmins") return net.registryAdmin[String(args[1])] ?? false;
  if (functionName === "getTimelock") {
    if (net.registryTimelock instanceof Error) throw net.registryTimelock;
    return net.registryTimelock;
  }
  throw new Error(`unexpected read ${functionName}`);
});
const client = { readContract, simulateContract: simulate, waitForTransactionReceipt: waitReceipt };

vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => ({ status: net.connected ? "connected" : "disconnected", address: net.connected ? ME : undefined }),
  usePublicClient: () => client,
  useWriteContract: () => ({ writeContractAsync: write }),
}));
vi.mock("../../../hooks/useCommunityModules", () => ({
  useCommunityModules: () =>
    net.modulesError
      ? { isLoading: false, isError: true, modules: null, refetch: net.modulesRefetch }
      : { isLoading: false, modules: net.modules, refetch: net.modulesRefetch },
}));

import { useWriteSurface } from "../../../hooks/useWriteSurface";
import { isUserRejection, WriteRejectedError } from "../../../lib/admin/write-surface";

const surfaceOf = (patch: Partial<Parameters<typeof useWriteSurface>[0]> = {}) =>
  renderHook(() => useWriteSurface({ communityId: 1, targetId: "storeCatalog", abi: ABI, functionName: "setCommunityActive", ...patch }));

beforeEach(() => {
  net.modulesError = false;
  net.modulesRefetch.mockReset();
  simulate.mockReset();
  write.mockReset();
  waitReceipt.mockReset();
  readContract.mockClear();
  net.walletCanCall = [false, 0];
  net.timelockCanCall = [false, 0];
  net.role = 8n;
  net.registryTimelock = ZERO;
  net.registryAdmin = {};
  net.modules = { storeCatalog: TOKEN, accessManager: AM };
  net.connected = true;
  window.sessionStorage.clear();
});

describe("useWriteSurface when the community modules cannot be read (SHI-358)", () => {
  it("stays disabled with the read failure as reason, even for a wallet with the role, and offers the module Retry", async () => {
    net.modulesError = true;
    net.walletCanCall = [true, 0];
    const { result } = surfaceOf({ target: TOKEN, accessManager: AM });
    await act(async () => {});
    expect(result.current.surface).toEqual({ kind: "disabled", reason: "modules_unreadable" });
    result.current.retryModules();
    expect(net.modulesRefetch).toHaveBeenCalledTimes(1);
    net.walletCanCall = [false, 0];
  });
});

describe("useWriteSurface", () => {
  it("direct: simulates before it writes and writes the simulated request", async () => {
    net.walletCanCall = [true, 0];
    simulate.mockResolvedValue({ request: { functionName: "setCommunityActive", simulated: true } });
    write.mockResolvedValue("0xhash");
    waitReceipt.mockResolvedValue({ status: "success" });
    const { result } = surfaceOf();
    await waitFor(() => expect(result.current.surface.kind).toBe("direct"));

    let out: { txHash: string } | undefined;
    await act(async () => {
      out = await result.current.execute([]);
    });
    expect(out?.txHash).toBe("0xhash");
    expect(simulate).toHaveBeenCalledWith(expect.objectContaining({ address: TOKEN, functionName: "setCommunityActive", account: ME }));
    expect(write).toHaveBeenCalledWith({ functionName: "setCommunityActive", simulated: true, chainId: 84532 });
    expect(simulate.mock.invocationCallOrder[0]).toBeLessThan(write.mock.invocationCallOrder[0]);
  });

  it("SHI-333: sends the native value of a payable call (jury fee) through the simulation", async () => {
    net.walletCanCall = [true, 0];
    simulate.mockResolvedValue(undefined);
    write.mockResolvedValue("0xhash");
    waitReceipt.mockResolvedValue({ status: "success" });
    const { result } = surfaceOf({ unrestricted: true });
    await waitFor(() => expect(result.current.surface.kind).toBe("direct"));
    await act(async () => {
      await result.current.execute([], { value: 7n });
    });
    expect(simulate).toHaveBeenCalledWith(expect.objectContaining({ value: 7n }));
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ value: 7n }));
  });

  it("SHI-337: reads the value to send with its own arguments (the fee of one offer)", async () => {
    net.walletCanCall = [true, 0];
    simulate.mockResolvedValue(undefined);
    write.mockResolvedValue("0xhash");
    waitReceipt.mockResolvedValue({ status: "success" });
    readContract.mockImplementationOnce(async () => 11n as never);
    const { result } = surfaceOf({ unrestricted: true });
    await waitFor(() => expect(result.current.surface.kind).toBe("direct"));
    await act(async () => {
      await result.current.execute([], { valueFrom: "arbitrationCost", valueFromArgs: [4n] });
    });
    expect(readContract).toHaveBeenCalledWith(expect.objectContaining({ address: TOKEN, functionName: "arbitrationCost", args: [4n] }));
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ value: 11n }));
  });

  it("reports distinct phases: simulating, then awaiting the signature (before the wallet is asked), then confirming", async () => {
    net.walletCanCall = [true, 0];
    simulate.mockResolvedValue({ request: { functionName: "setCommunityActive" } });
    const phases: string[] = [];
    write.mockImplementation(async () => {
      phases.push("wallet-asked");
      return "0xhash";
    });
    waitReceipt.mockResolvedValue({ status: "success" });
    const { result } = surfaceOf();
    await waitFor(() => expect(result.current.surface.kind).toBe("direct"));
    await act(async () => {
      await result.current.execute([], { onPhase: (phase) => phases.push(phase) });
    });
    expect(phases).toEqual(["simulating", "awaiting_signature", "wallet-asked", "confirming"]);
  });

  it("surfaces the revert shortMessage and never writes when the simulation fails", async () => {
    net.walletCanCall = [true, 0];
    simulate.mockRejectedValue(Object.assign(new Error("long viem text"), { shortMessage: "Token is paused" }));
    const { result } = surfaceOf();
    await waitFor(() => expect(result.current.surface.kind).toBe("direct"));
    await expect(result.current.execute([])).rejects.toThrow("Token is paused");
    expect(write).not.toHaveBeenCalled();
  });

  it("a rejected wallet signature is a WriteRejectedError, not a simulation failure", async () => {
    net.walletCanCall = [true, 0];
    simulate.mockResolvedValue({ request: { functionName: "setCommunityActive" } });
    write.mockRejectedValue(Object.assign(new Error("long viem text"), { name: "UserRejectedRequestError", shortMessage: "User rejected the request." }));
    const { result } = surfaceOf();
    await waitFor(() => expect(result.current.surface.kind).toBe("direct"));
    const error = await result.current.execute([]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(isUserRejection(error)).toBe(true);
  });

  it("a simulation failure that mentions rejection stays a plain failure (only the signing step can be rejected)", async () => {
    net.walletCanCall = [true, 0];
    simulate.mockRejectedValue(Object.assign(new Error("x"), { shortMessage: "User rejected the request." }));
    const { result } = surfaceOf();
    await waitFor(() => expect(result.current.surface.kind).toBe("direct"));
    const error = await result.current.execute([]).catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(WriteRejectedError);
    // The phase survives classification: callers using isUserRejection on the thrown error must not see a rejection.
    expect(isUserRejection(error)).toBe(false);
  });

  it("a delayed grant is disabled and execute refuses to send", async () => {
    net.walletCanCall = [false, 3600];
    const { result } = surfaceOf();
    await waitFor(() => expect(result.current.surface).toEqual({ kind: "disabled", reason: "delayed_grant" }));
    await expect(result.current.execute([])).rejects.toThrow();
    expect(simulate).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it("Admin-managed wallet without the role: disabled with the role guarding the selector (F-01)", async () => {
    const { result } = surfaceOf();
    await waitFor(() => expect(result.current.surface).toEqual({ kind: "disabled", reason: "needs_role", roleId: 8 }));
  });

  it("falls back to the generic reason when the role id cannot be read", async () => {
    net.role = new Error("rpc");
    const { result } = surfaceOf();
    await waitFor(() => expect(result.current.surface).toEqual({ kind: "disabled", reason: "needs_function_role" }));
  });

  it("Governance-managed: a wallet without the role gets a proposal when the timelock can execute", async () => {
    net.modules = { storeCatalog: TOKEN, accessManager: AM, governor: GOVERNOR, timelock: TIMELOCK };
    net.timelockCanCall = [true, 0];
    const { result } = surfaceOf();
    await waitFor(() => expect(result.current.surface.kind).toBe("proposal"));

    let saved = false;
    act(() => {
      saved = result.current.prepareProposal([], "Pause token");
    });
    expect(saved).toBe(true);
    const draft = parseCallDraft(window.sessionStorage.getItem(moduleCallDraftKey(1)));
    // The address too: the composer refuses the draft if the module at that target changed in between
    expect(draft).toMatchObject({ targetId: "storeCatalog", target: TOKEN, functionName: "setCommunityActive", summary: "Pause token" });
    await expect(result.current.execute([])).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
  });

  it("does not store a draft while the surface is not a proposal", async () => {
    const { result } = surfaceOf();
    await waitFor(() => expect(result.current.surface.kind).toBe("disabled"));
    expect(result.current.prepareProposal([], "x")).toBe(false);
    expect(window.sessionStorage.getItem(moduleCallDraftKey(1))).toBeNull();
  });

  it("registry timelock gate: a direct-capable wallet is moved to the proposal path (R-02)", async () => {
    net.walletCanCall = [true, 0];
    net.registryTimelock = TIMELOCK;
    net.modules = { storeCatalog: TOKEN, accessManager: AM, governor: GOVERNOR, timelock: TIMELOCK };
    const { result } = surfaceOf({ timelockGated: true });
    await waitFor(() => expect(result.current.surface.kind).toBe("proposal"));
  });

  it("registry timelock gate: no timelock registered keeps the direct path; unreadable fails closed", async () => {
    net.walletCanCall = [true, 0];
    const open = surfaceOf({ timelockGated: true });
    await waitFor(() => expect(open.result.current.surface.kind).toBe("direct"));

    net.registryTimelock = new Error("rpc");
    const closed = surfaceOf({ timelockGated: true });
    await waitFor(() => expect(closed.result.current.surface).toEqual({ kind: "disabled", reason: "unverifiable" }));
  });

  it("unrestricted functions are direct for any connected wallet without an AccessManager read", async () => {
    const { result } = surfaceOf({ unrestricted: true });
    await waitFor(() => expect(result.current.surface.kind).toBe("direct"));
    expect(readContract).not.toHaveBeenCalled();
  });

  it("disconnected wallet and unresolved module are disabled with their own reasons", async () => {
    net.connected = false;
    const off = surfaceOf();
    expect(off.result.current.surface).toEqual({ kind: "disabled", reason: "wallet_disconnected" });
    net.connected = true;
    net.modules = {};
    const missing = surfaceOf();
    expect(missing.result.current.surface).toEqual({ kind: "disabled", reason: "module_unresolved" });
  });

  it("execute throws when the receipt is a revert (never reports success)", async () => {
    net.walletCanCall = [true, 0];
    simulate.mockResolvedValue({ request: {} });
    write.mockResolvedValue("0xhash");
    waitReceipt.mockResolvedValue({ status: "reverted" });
    const { result } = surfaceOf();
    await waitFor(() => expect(result.current.surface.kind).toBe("direct"));
    await expect(result.current.execute([])).rejects.toThrow();
  });

  it("authority=communityAdmin: direct for a registry community admin even when AccessManager canCall is false", async () => {
    net.walletCanCall = [false, 0];
    net.registryAdmin = { [ME]: true };
    const { result } = surfaceOf({ authority: "communityAdmin" });
    await waitFor(() => expect(result.current.surface.kind).toBe("direct"));
    expect(readContract.mock.calls.some(([a]) => a.functionName === "communityAdmins" && a.args[0] === 1n && a.args[1] === ME)).toBe(true);
  });

  it("authority=communityAdmin: disabled for an AccessManager-authorized wallet that is not a registry admin", async () => {
    net.walletCanCall = [true, 0];
    net.registryAdmin = {};
    const { result } = surfaceOf({ authority: "communityAdmin" });
    await waitFor(() => expect(result.current.surface.kind).toBe("disabled"));
  });
});
