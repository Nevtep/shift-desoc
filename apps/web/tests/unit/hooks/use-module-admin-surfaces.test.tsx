import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CREDENTIAL_ADMIN_CONFIG } from "../../../hooks/useCredentials";
import { moduleCallDraftKey, parseCallDraft, resolveFunctionSelector } from "../../../lib/admin/module-call";

const ME = "0x00000000000000000000000000000000000000a1";
const AM = "0x00000000000000000000000000000000000000a2";
const CM = "0x00000000000000000000000000000000000000b3";
const TIMELOCK = "0x00000000000000000000000000000000000000d4";
const GOVERNOR = "0x00000000000000000000000000000000000000e5";

const net = {
  wallet: {} as Record<string, [boolean, number]>,
  walletDefault: [false, 0] as [boolean, number],
  timelock: [false, 0] as [boolean, number],
  governor: false,
  modulesFailed: false,
  modulesUnavailable: false,
  modulesRefetch: vi.fn(),
};
const selector = (fn: string) => resolveFunctionSelector(CREDENTIAL_ADMIN_CONFIG.abi, fn);
const client = {
  simulateContract: vi.fn(),
  waitForTransactionReceipt: vi.fn(),
  readContract: async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
    if (functionName === "getTargetFunctionRole") return 16n;
    if (args[0] === ME) {
      const name = Object.keys(net.wallet).find((n) => selector(n) === args[2]);
      return name ? net.wallet[name] : net.walletDefault;
    }
    return net.timelock;
  },
};

vi.mock("wagmi", () => ({
  useChainId: () => 84532,
  useAccount: () => ({ status: "connected", address: ME }),
  usePublicClient: () => client,
  useWriteContract: () => ({ writeContractAsync: vi.fn() }),
}));
vi.mock("../../../hooks/useCommunityModules", () => ({
  useCommunityModules: () => net.modulesUnavailable ? { isLoading: false, isError: false, isUnavailable: true, modules: null, refetch: net.modulesRefetch } : net.modulesFailed ? { isLoading: false, isError: true, modules: null, refetch: net.modulesRefetch } : ({
    isLoading: false,
    modules: {
      accessManager: AM,
      credentialManager: CM,
      ...(net.governor ? { governor: GOVERNOR, timelock: TIMELOCK } : {}),
    },
  }),
}));

import { useModuleAdmin } from "../../../hooks/useModuleAdmin";

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
);
const run = () => renderHook(() => useModuleAdmin(1, CREDENTIAL_ADMIN_CONFIG), { wrapper });

beforeEach(() => {
  net.modulesFailed = false;
  net.modulesUnavailable = false;
  net.modulesRefetch.mockReset();
  net.wallet = {};
  net.walletDefault = [false, 0];
  net.timelock = [false, 0];
  net.governor = false;
  window.sessionStorage.clear();
});

describe("useModuleAdmin when the community modules cannot be read (SHI-358)", () => {
  it("every function stays disabled with the failed read as reason, never as a missing module", async () => {
    net.modulesFailed = true;
    net.walletDefault = [true, 0];
    const { result } = run();
    await waitFor(() => expect(Object.values(result.current.surfaces).length).toBeGreaterThan(0));
    for (const surface of Object.values(result.current.surfaces)) expect(surface).toEqual({ kind: "disabled", reason: "modules_unreadable" });
    result.current.retryModules();
    expect(net.modulesRefetch).toHaveBeenCalledTimes(1);
    expect(result.current.modulesRead.isError).toBe(true);
  });

  it("a read that cannot run is its own reason, not a missing module", async () => {
    net.modulesUnavailable = true;
    const { result } = run();
    await waitFor(() => expect(Object.values(result.current.surfaces).length).toBeGreaterThan(0));
    for (const surface of Object.values(result.current.surfaces)) expect(surface).toEqual({ kind: "disabled", reason: "modules_unavailable" });
  });
});

describe("useModuleAdmin (multi-function write surface)", () => {
  it("F-01: Admin-managed wallet without the role gets no proposal path", async () => {
    const { result } = run();
    await waitFor(() => expect(result.current.authority.grantCredential).toBe("unauthorized"));
    expect(result.current.proposal.available).toBe(false);
    expect(result.current.surfaces.grantCredential).toEqual({ kind: "disabled", reason: "needs_role", roleId: 16 });
    expect(result.current.proposal.prepare({ functionName: "grantCredential", args: [] }, "x")).toBe(false);
    await expect(result.current.execute({ functionName: "grantCredential", args: [] })).rejects.toThrow();
  });

  it("Governance-managed: the timelock can execute, so every function becomes a proposal", async () => {
    net.governor = true;
    net.timelock = [true, 0];
    const { result } = run();
    await waitFor(() => expect(result.current.surfaces.grantCredential.kind).toBe("proposal"));
    expect(result.current.proposal.available).toBe(true);
    expect(result.current.proposal.prepare({ functionName: "grantCredential", args: [1n] }, "Grant")).toBe(true);
    expect(parseCallDraft(window.sessionStorage.getItem(moduleCallDraftKey(1)))).toMatchObject({
      targetId: "credentialManager",
      functionName: "grantCredential",
    });
  });

  it("a wallet that can call every function writes directly", async () => {
    net.walletDefault = [true, 0];
    const { result } = run();
    await waitFor(() => expect(result.current.authority.grantCredential).toBe("verified"));
    expect(CREDENTIAL_ADMIN_CONFIG.functions.every((fn) => result.current.authority[fn] === "verified")).toBe(true);
  });

  it("a delayed grant is reported as delayed and never offered as a proposal", async () => {
    net.governor = true;
    net.timelock = [true, 0];
    net.wallet = { grantCredential: [false, 3600] };
    const { result } = run();
    await waitFor(() => expect(result.current.authority.grantCredential).toBe("delayed"));
    expect(result.current.proposal.available).toBe(false);
  });

  it("execute throws when the receipt is a revert instead of reporting success", async () => {
    net.walletDefault = [true, 0];
    client.simulateContract.mockResolvedValue({});
    client.waitForTransactionReceipt.mockResolvedValue({ status: "reverted" });
    const { result } = run();
    await waitFor(() => expect(result.current.authority.grantCredential).toBe("verified"));
    await expect(result.current.execute({ functionName: "grantCredential", args: [] })).rejects.toThrow();
  });
});
