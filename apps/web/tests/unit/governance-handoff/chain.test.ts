import { describe, expect, it, vi } from "vitest";

import { readHandoffState, runHandoffStep } from "../../../lib/governance-handoff/chain";
import type { HandoffStep } from "../../../lib/governance-handoff/plan";

const A = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as `0x${string}`;
const WALLET = A(0xa1);
const TIMELOCK = A(3);
const ZERO = A(0);

const modules = {
  accessManager: A(1),
  membershipToken: A(2),
  timelock: TIMELOCK,
  governor: A(4),
  credentialManager: A(6),
  treasuryVault: undefined,
  treasuryAdapter: undefined,
};

function fakeClient(reads: Record<string, unknown>, receiptStatus: "success" | "reverted" = "success") {
  const calls: string[] = [];
  return {
    calls,
    readContract: vi.fn(async ({ functionName, args }: { functionName: string; args?: readonly unknown[] }) => {
      const key = `${functionName}:${(args ?? []).map(String).join(",")}`;
      if (key in reads) return reads[key];
      if (functionName in reads) return reads[functionName];
      throw new Error(`unexpected read ${key}`);
    }),
    simulateContract: vi.fn(async (req: { functionName: string }) => {
      calls.push(`simulate:${req.functionName}`);
      return { request: { ...req, simulated: true } };
    }),
    waitForTransactionReceipt: vi.fn(async () => {
      calls.push("wait");
      return { status: receiptStatus };
    }),
  };
}

describe("runHandoffStep", () => {
  it("simulates, then writes the simulated request, then waits for a successful receipt", async () => {
    const client = fakeClient({});
    const write = vi.fn(async () => {
      client.calls.push("write");
      return "0xhash" as `0x${string}`;
    });
    const step: HandoffStep = {
      id: "revokeWalletAdmin",
      kind: "call",
      call: { address: A(1), abi: [], functionName: "revokeRole", args: [0n, WALLET] },
    };
    const hashes = await runHandoffStep(step, { publicClient: client as never, wallet: WALLET, writeContractAsync: write as never });
    expect(client.calls).toEqual(["simulate:revokeRole", "write", "wait"]);
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ simulated: true }));
    expect(hashes).toEqual(["0xhash"]);
  });

  it("fails and reports a reverted receipt", async () => {
    const client = fakeClient({}, "reverted");
    const write = vi.fn(async () => "0xhash" as `0x${string}`);
    const step: HandoffStep = { id: "delegateSelf", kind: "call", call: { address: A(2), abi: [], functionName: "delegate", args: [WALLET] } };
    await expect(runHandoffStep(step, { publicClient: client as never, wallet: WALLET, writeContractAsync: write as never })).rejects.toThrow(/reverted/i);
  });

  it("never writes when the simulation fails", async () => {
    const client = fakeClient({});
    client.simulateContract.mockRejectedValueOnce(new Error("AccessManagerUnauthorizedAccount"));
    const write = vi.fn();
    const step: HandoffStep = { id: "grantAdminToTimelock", kind: "call", call: { address: A(1), abi: [], functionName: "grantRole", args: [0n, TIMELOCK, 0] } };
    await expect(runHandoffStep(step, { publicClient: client as never, wallet: WALLET, writeContractAsync: write as never })).rejects.toThrow(/Unauthorized/);
    expect(write).not.toHaveBeenCalled();
  });

  it("resolves timelock role names and the member course id from the contract before sending", async () => {
    const client = fakeClient({ PROPOSER_ROLE: "0xprop", MEMBER_COURSE: "0xcourse" });
    const write = vi.fn(async () => "0xhash" as `0x${string}`);
    await runHandoffStep(
      { id: "timelockGrantProposer", kind: "call", call: { address: TIMELOCK, abi: [], functionName: "grantRole", args: ["PROPOSER_ROLE", A(4)] } },
      { publicClient: client as never, wallet: WALLET, writeContractAsync: write as never },
    );
    expect(client.simulateContract).toHaveBeenCalledWith(expect.objectContaining({ args: ["0xprop", A(4)], account: WALLET }));
    await runHandoffStep(
      { id: "courseVerifierToTimelock", kind: "call", call: { address: A(6), abi: [], functionName: "setCourseVerifier", args: ["MEMBER_COURSE", TIMELOCK] } },
      { publicClient: client as never, wallet: WALLET, writeContractAsync: write as never },
    );
    expect(client.simulateContract).toHaveBeenLastCalledWith(expect.objectContaining({ args: ["0xcourse", TIMELOCK] }));
  });
});

describe("write pinning (Copilot 5, 1)", () => {
  const callStep: HandoffStep = { id: "delegateSelf", kind: "call", call: { address: A(2), abi: [], functionName: "delegate", args: [WALLET] } };
  it("pins the starting chainId on the write request", async () => {
    const client = fakeClient({});
    const write = vi.fn(async () => "0xh" as `0x${string}`);
    await runHandoffStep(callStep, { publicClient: client as never, wallet: WALLET, writeContractAsync: write as never, chainId: 84532, isCurrent: () => true });
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ chainId: 84532 }));
  });
  it("does not submit when the run context changed after the simulation", async () => {
    const client = fakeClient({});
    const write = vi.fn();
    let current = true;
    client.simulateContract.mockImplementationOnce(async (req: { functionName: string }) => {
      current = false;
      return { request: req };
    });
    await expect(
      runHandoffStep(callStep, { publicClient: client as never, wallet: WALLET, writeContractAsync: write as never, chainId: 84532, isCurrent: () => current }),
    ).rejects.toThrow(/context/i);
    expect(write).not.toHaveBeenCalled();
  });
});

describe("revokeWalletAdmin precheck", () => {
  const step: HandoffStep = {
    id: "revokeWalletAdmin",
    kind: "call",
    call: { address: A(1), abi: [], functionName: "revokeRole", args: [0n, WALLET] },
    precheck: { address: A(1), abi: [], functionName: "hasRole", args: [0n, TIMELOCK] },
  };
  it("does not send when the chain says the timelock lacks ADMIN", async () => {
    const client = fakeClient({ hasRole: [false, 0] });
    const write = vi.fn();
    await expect(runHandoffStep(step, { publicClient: client as never, wallet: WALLET, writeContractAsync: write as never })).rejects.toThrow(/timelock/i);
    expect(client.simulateContract).not.toHaveBeenCalled();
  });
  it("does not send when the timelock ADMIN grant has a non-zero execution delay", async () => {
    const client = fakeClient({ hasRole: [true, 3600] });
    await expect(runHandoffStep(step, { publicClient: client as never, wallet: WALLET, writeContractAsync: vi.fn() as never })).rejects.toThrow(/delay/i);
    expect(client.simulateContract).not.toHaveBeenCalled();
  });
  it("sends when the chain confirms the timelock holds ADMIN", async () => {
    const client = fakeClient({ hasRole: [true, 0] });
    const write = vi.fn(async () => "0xh" as `0x${string}`);
    await runHandoffStep(step, { publicClient: client as never, wallet: WALLET, writeContractAsync: write as never });
    expect(write).toHaveBeenCalled();
  });
});

describe("renounce prechecks", () => {
  const step: HandoffStep = {
    id: "renounceTimelockAdmin",
    kind: "call",
    call: { address: TIMELOCK, abi: [], functionName: "renounceRole", args: ["DEFAULT_ADMIN_ROLE", WALLET] },
    prechecks: [{ address: TIMELOCK, abi: [], functionName: "hasRole", args: ["PROPOSER_ROLE", A(4)] }],
  };
  it("resolves role names and refuses when the Governor lacks the role", async () => {
    const client = fakeClient({ PROPOSER_ROLE: "0xprop", "hasRole:0xprop,0x0000000000000000000000000000000000000004": false });
    await expect(runHandoffStep(step, { publicClient: client as never, wallet: WALLET, writeContractAsync: vi.fn() as never })).rejects.toThrow(/Governor|PROPOSER|precheck/i);
    expect(client.simulateContract).not.toHaveBeenCalled();
  });
  it("sends once the Governor role is present", async () => {
    const client = fakeClient({ PROPOSER_ROLE: "0xprop", DEFAULT_ADMIN_ROLE: "0xadmin", "hasRole:0xprop,0x0000000000000000000000000000000000000004": true });
    const write = vi.fn(async () => "0xh" as `0x${string}`);
    await runHandoffStep(step, { publicClient: client as never, wallet: WALLET, writeContractAsync: write as never });
    expect(write).toHaveBeenCalled();
  });
});

describe("readHandoffState", () => {
  const baseReads = {
    [`hasRole:0,${WALLET}`]: [true, 0],
    [`hasRole:0,${TIMELOCK}`]: [false, 0],
    [`getAccess:11,${WALLET}`]: [0n, 0, 0, 0n],
    [`getAccess:16,${WALLET}`]: [1n, 0, 0, 0n],
    totalSupply: 50n,
    balanceOf: 50n,
    delegates: ZERO,
    PROPOSER_ROLE: "0xprop",
    EXECUTOR_ROLE: "0xexec",
    CANCELLER_ROLE: "0xcanc",
    DEFAULT_ADMIN_ROLE: "0xadmin",
    [`hasRole:0xprop,${A(4)}`]: true,
    [`hasRole:0xexec,${A(4)}`]: false,
    [`hasRole:0xcanc,${A(4)}`]: true,
    [`hasRole:0xadmin,${WALLET}`]: true,
    MEMBER_COURSE: "0xcourse",
    getCourse: { exists: true, verifier: A(0xbb) },
    communityAdmins: false,
    communityAdminCount: 1n,
  };

  it("reads authority, founder power, timelock roles, course and registry admin, and attaches the admin_managed wiring checks", async () => {
    const client = fakeClient(baseReads);
    const checks = [{ key: "ROLE_RR_DISTRIBUTOR" as const, label: "x", passed: true }];
    const readWiring = vi.fn(async () => checks);
    const state = await readHandoffState(client as never, {
      chainId: 84532,
      communityId: 7,
      wallet: WALLET,
      modules: modules as never,
      communityRegistry: A(5),
      formerAdmin: WALLET,
      readWiring,
    });
    expect(state.walletHasAdmin).toBe(true);
    expect(state.timelockHasAdmin).toBe(false);
    expect(state.walletHasApproverRole).toBe(true);
    expect(state.totalSupply).toBe(50n);
    expect(state.walletDelegate).toBe(ZERO);
    expect(state.governorTimelockRoles).toEqual({ proposer: true, executor: false, canceller: true });
    expect(state.walletTimelockAdmin).toBe(true);
    expect(state.memberCourse).toEqual({ exists: true, verifierIsTimelock: false });
    expect(state.timelockIsRegistryAdmin).toBe(false);
    expect(state.walletIsRegistryAdmin).toBe(false);
    expect(state.registryAdminCount).toBe(1n);
    expect(state.timelockAdminExecutionDelay).toBe(0);
    expect(state.wiringChecks).toBe(checks);
    expect(readWiring).toHaveBeenCalledWith("admin_managed", expect.anything());
  });

  it("treats a PENDING (delayed, not yet active) minter or approver grant as held, so it is removed", async () => {
    const client = fakeClient({ ...baseReads, [`getAccess:11,${WALLET}`]: [9_999_999_999n, 3600, 0, 0n], [`getAccess:16,${WALLET}`]: [9_999_999_999n, 0, 0, 0n] });
    const state = await readHandoffState(client as never, { chainId: 84532, communityId: 7, wallet: WALLET, modules: modules as never, communityRegistry: A(5), formerAdmin: WALLET, readWiring: async () => [] });
    expect(state.walletHasMinterRole).toBe(true);
    expect(state.walletHasApproverRole).toBe(true);
  });

  it("probes a distinct former admin with getAccess/hasRole and fails closed when it cannot be identified", async () => {
    const CREATOR = A(0xc7);
    const reads = {
      ...baseReads,
      [`getAccess:0,${CREATOR}`]: [5n, 0, 0, 0n],
      [`getAccess:11,${CREATOR}`]: [9_999_999_999n, 3600, 0, 0n],
      [`getAccess:16,${CREATOR}`]: [0n, 0, 0, 0n],
      [`hasRole:0xadmin,${CREATOR}`]: true,
    };
    const state = await readHandoffState(fakeClient(reads) as never, { chainId: 84532, communityId: 7, wallet: WALLET, modules: modules as never, communityRegistry: A(5), formerAdmin: CREATOR, readWiring: async () => [] });
    expect(state.formerAdmin).toBe(CREATOR);
    expect(state.formerAdminAccess).toEqual({ admin: true, timelockAdmin: true, minter: true, approver: false });
    const unresolved = await readHandoffState(fakeClient(baseReads) as never, { chainId: 84532, communityId: 7, wallet: WALLET, modules: modules as never, communityRegistry: A(5), formerAdmin: null, readWiring: async () => [] });
    expect(unresolved.formerAdmin).toBeUndefined();
  });
});
