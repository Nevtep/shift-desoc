import { describe, expect, it, vi } from "vitest";
import { encodeFunctionData, getAddress, keccak256 } from "viem";

import { SAFE_ABI, buildSetupData, predictSafeAddress, treasurySaltNonce } from "../../../../lib/deploy/safe-treasury";
import { completeTreasuryHandoff, provisionTreasurySafeStep, setupTreasuryGuardStep } from "../../../../lib/deploy/safe-treasury-steps";

const DEPLOYER = getAddress("0x1111111111111111111111111111111111111111");
const TIMELOCK = getAddress("0x2222222222222222222222222222222222222222");
const INFRA = {
  safeL2: getAddress("0xEdd160fEBBD92E350D4D398fb636302fccd67C7e"),
  safeProxyFactory: getAddress("0x14F2982D601c9458F93bd70B218933A6f8165e7b"),
  fallbackHandler: getAddress("0x54e86d004d71a8D2112ec75FaCE57D730b0433F3"),
};
const CODE = { safeL2: "0x6001", safeProxyFactory: "0x6002", fallbackHandler: "0x6003" } as const;
const HASHES = { safeL2: keccak256(CODE.safeL2), safeProxyFactory: keccak256(CODE.safeProxyFactory), fallbackHandler: keccak256(CODE.fallbackHandler) };
const word = (a: string) => `0x${"00".repeat(12)}${a.slice(2).toLowerCase()}`;
const ZERO_WORD = `0x${"00".repeat(32)}`;

/** A tiny in-memory chain: just the reads the Safe steps perform. */
function fakeClient(opts: { safeExists?: boolean; owners?: string[]; threshold?: number; singleton?: string; guardSlot?: string; moduleGuardSlot?: string }) {
  const safeAddress = { value: "" };
  const client = {
    getBytecode: vi.fn(async ({ address }: { address: string }) => {
      const hit = (Object.entries(INFRA) as [keyof typeof CODE, string][]).find(([, a]) => a.toLowerCase() === address.toLowerCase());
      if (hit) return CODE[hit[0]];
      return address === safeAddress.value && opts.safeExists ? "0x6004" : undefined;
    }),
    getStorageAt: vi.fn(async ({ slot }: { slot: string }) => {
      if (slot === ZERO_WORD) return word(opts.singleton ?? INFRA.safeL2);
      if (slot.startsWith("0x6c9a")) return word(INFRA.fallbackHandler);
      if (slot.startsWith("0x4a20")) return opts.guardSlot ?? ZERO_WORD;
      if (slot.startsWith("0xb104")) return opts.moduleGuardSlot ?? ZERO_WORD;
      return ZERO_WORD;
    }),
    readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
      if (functionName === "proxyCreationCode") return "0x6080";
      if (functionName === "getOwners") return opts.owners ?? [DEPLOYER];
      if (functionName === "getThreshold") return BigInt(opts.threshold ?? 1);
      if (functionName === "getModulesPaginated") return [[], "0x0000000000000000000000000000000000000001"];
      throw new Error(`unexpected read ${functionName}`);
    }),
  };
  return { client, safeAddress };
}

async function predicted(client: never) {
  return predictSafeAddress(client, INFRA, buildSetupData([DEPLOYER], 1, INFRA.fallbackHandler), treasurySaltNonce(5));
}

describe("provisionTreasurySafeStep (SHI-245)", () => {
  it("creates the Safe with the deterministic salt when no code exists yet, then verifies it", async () => {
    const { client, safeAddress } = fakeClient({});
    safeAddress.value = await predicted(client as never);
    const write = vi.fn(async () => {
      // after the creation tx the proxy has code
      (client.getBytecode as any).mockImplementation(async ({ address }: { address: string }) => {
        const hit = (Object.entries(INFRA) as [keyof typeof CODE, string][]).find(([, a]) => a.toLowerCase() === address.toLowerCase());
        return hit ? CODE[hit[0]] : "0x6004";
      });
    });
    const result = await provisionTreasurySafeStep({ publicClient: client as never, write, deploy: vi.fn(), connected: DEPLOYER }, { infra: INFRA, codeHashes: HASHES, communityId: 5n });
    expect(result).toEqual({ safe: safeAddress.value, created: true });
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][0]).toMatchObject({ address: INFRA.safeProxyFactory, functionName: "createProxyWithNonce", args: [INFRA.safeL2, buildSetupData([DEPLOYER], 1, INFRA.fallbackHandler), treasurySaltNonce(5)] });
  });

  it("reuses a Safe that already exists after verifying its owners (resume)", async () => {
    const { client, safeAddress } = fakeClient({ safeExists: true });
    safeAddress.value = await predicted(client as never);
    const write = vi.fn();
    const result = await provisionTreasurySafeStep({ publicClient: client as never, write, deploy: vi.fn(), connected: DEPLOYER }, { infra: INFRA, codeHashes: HASHES, communityId: 5n });
    expect(result.created).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it.each(["0x4a20", "0xb104"])("SHI-349: leaves a Safe with a guard (%s) alone and creates another one for the community", async (guardSlot) => {
    const { client } = fakeClient({});
    const first = await predicted(client as never);
    const second = await predictSafeAddress(client as never, INFRA, buildSetupData([DEPLOYER], 1, INFRA.fallbackHandler), treasurySaltNonce(5, 1));
    const created = new Set<string>([first]);
    const infra = client.getBytecode.getMockImplementation()!;
    client.getBytecode.mockImplementation(async (args) => (created.has(args.address) ? "0x6004" : infra(args)));
    const storage = client.getStorageAt.getMockImplementation()! as (args: { slot: string }) => Promise<string>;
    client.getStorageAt.mockImplementation((async ({ address, slot }: { address: string; slot: string }) =>
      address === first && slot.startsWith(guardSlot) ? word(TIMELOCK) : storage({ slot })) as never);
    const write = vi.fn(async () => void created.add(second));
    const provision = () =>
      provisionTreasurySafeStep({ publicClient: client as never, write, deploy: vi.fn(), connected: DEPLOYER }, { infra: INFRA, codeHashes: HASHES, communityId: 5n });
    expect(await provision()).toEqual({ safe: second, created: true });
    expect(await provision()).toEqual({ safe: second, created: false });
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("refuses a pre-deployed Safe owned by someone else, before sending anything", async () => {
    const { client, safeAddress } = fakeClient({ safeExists: true, owners: ["0x9999999999999999999999999999999999999999"] });
    safeAddress.value = await predicted(client as never);
    const write = vi.fn();
    await expect(provisionTreasurySafeStep({ publicClient: client as never, write, deploy: vi.fn(), connected: DEPLOYER }, { infra: INFRA, codeHashes: HASHES, communityId: 5n })).rejects.toThrow(/owners mismatch/);
    expect(write).not.toHaveBeenCalled();
  });

  it("refuses Safe contracts whose code hash is not the recorded one, before creating anything", async () => {
    const { client } = fakeClient({});
    const write = vi.fn();
    await expect(
      provisionTreasurySafeStep({ publicClient: client as never, write, deploy: vi.fn(), connected: DEPLOYER }, { infra: INFRA, codeHashes: { ...HASHES, safeL2: keccak256("0x00") }, communityId: 5n }),
    ).rejects.toThrow(/Code hash mismatch for safeL2/);
    expect(write).not.toHaveBeenCalled();
  });

  it("names the Safe contract that the network does not have, before creating anything (SHI-349)", async () => {
    const { client } = fakeClient({});
    const present = client.getBytecode.getMockImplementation()!;
    client.getBytecode.mockImplementation(async (args) => (args.address === INFRA.fallbackHandler ? undefined : present(args)));
    const write = vi.fn();
    document.cookie = "shift_locale=en";
    await expect(
      provisionTreasurySafeStep({ publicClient: client as never, write, deploy: vi.fn(), connected: DEPLOYER }, { infra: INFRA, codeHashes: HASHES, communityId: 5n }),
    ).rejects.toThrow(`Safe's TokenCallbackHandler (${INFRA.fallbackHandler}) has no code on this network, so the treasury cannot be created.`);
    document.cookie = "shift_locale=; max-age=0";
    expect(write).not.toHaveBeenCalled();
  });
});

describe("setupTreasuryGuardStep and completeTreasuryHandoff", () => {
  const guard = getAddress("0x3333333333333333333333333333333333333333");
  const helper = getAddress("0x4444444444444444444444444444444444444444");
  const common = {
    safe: getAddress("0x5555555555555555555555555555555555555555"),
    communityId: 5n,
    accessManager: getAddress("0x6666666666666666666666666666666666666666"),
    adapter: getAddress("0x7777777777777777777777777777777777777777"),
    paramController: getAddress("0x8888888888888888888888888888888888888888"),
    timelock: TIMELOCK,
    helper,
    helperCodehash: keccak256("0x00") as `0x${string}`,
    guardArtifact: { abi: [] as never, bytecode: "0x60" as `0x${string}` },
  };

  it("a finished setup sends nothing again (idempotent resume)", async () => {
    const reads: Record<string, unknown> = { guard, timelock: TIMELOCK };
    const publicClient = {
      getBytecode: vi.fn(async () => "0x6001"),
      getStorageAt: vi.fn(async () => word(guard)),
      readContract: vi.fn(async ({ functionName }: { functionName: string }) => reads[functionName]),
    };
    const write = vi.fn();
    const deploy = vi.fn();
    const result = await setupTreasuryGuardStep({ publicClient: publicClient as never, write, deploy, connected: DEPLOYER }, { ...common, existingGuard: guard });
    expect(result.guard).toBe(guard);
    expect(write).not.toHaveBeenCalled();
    expect(deploy).not.toHaveBeenCalled();
  });

  it("a fresh setup installs the module guard first, then the transaction guard, then wires the adapter and the timelock", async () => {
    const reads: Record<string, unknown> = { guard: "0x0000000000000000000000000000000000000000", timelock: "0x0000000000000000000000000000000000000000" };
    const publicClient = {
      getBytecode: vi.fn(async () => "0x6001"),
      getStorageAt: vi.fn(async () => ZERO_WORD),
      readContract: vi.fn(async ({ functionName }: { functionName: string }) => reads[functionName]),
    };
    const write = vi.fn();
    const deploy = vi.fn(async () => guard);
    const result = await setupTreasuryGuardStep({ publicClient: publicClient as never, write, deploy, connected: DEPLOYER }, common);
    expect(result.guard).toBe(guard);
    expect(deploy).toHaveBeenCalledTimes(1);
    expect(deploy.mock.calls[0][0].args).toEqual([common.safe, 5n, common.accessManager, common.adapter, common.paramController, helper, common.helperCodehash]);
    const order = write.mock.calls.map((c) => {
      const a = c[0];
      return a.functionName === "execTransaction" ? `safe:${(a.args[2] as string).slice(0, 10)}` : a.functionName;
    });
    const selectorOf = (name: "setModuleGuard" | "setGuard") => encodeFunctionData({ abi: SAFE_ABI, functionName: name, args: [guard] }).slice(0, 10);
    expect(order.slice(0, 2)).toEqual([`safe:${selectorOf("setModuleGuard")}`, `safe:${selectorOf("setGuard")}`]);
    expect(order.slice(2)).toEqual(["setGuard", "bindTimelock"]);
  });

  it("the handoff delegatecalls the helper once and is skipped when the timelock already owns the Safe", async () => {
    const owners = { value: [DEPLOYER] as string[] };
    const publicClient = {
      getBytecode: vi.fn(async () => "0x6001"),
      getStorageAt: vi.fn(async () => word(guard)),
      readContract: vi.fn(async ({ functionName }: { functionName: string }) => {
        if (functionName === "getOwners") return owners.value;
        if (functionName === "getThreshold") return 1n;
        if (functionName === "getModulesPaginated") return [[], "0x0000000000000000000000000000000000000001"];
        throw new Error(functionName);
      }),
    };
    const write = vi.fn(async () => {
      owners.value = [TIMELOCK];
    });
    const deps = { publicClient: publicClient as never, write, deploy: vi.fn(), connected: DEPLOYER };
    await completeTreasuryHandoff(deps, { safe: common.safe, helper, timelock: TIMELOCK });
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][0]).toMatchObject({ address: common.safe, functionName: "execTransaction" });
    expect(write.mock.calls[0][0].args[3]).toBe(1); // operation = DelegateCall
    await completeTreasuryHandoff(deps, { safe: common.safe, helper, timelock: TIMELOCK });
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("reports the guard address right after it is deployed, before any install transaction", async () => {
    const reads: Record<string, unknown> = { guard: "0x0000000000000000000000000000000000000000", timelock: "0x0000000000000000000000000000000000000000" };
    const publicClient = {
      getBytecode: vi.fn(async () => "0x6001"),
      getStorageAt: vi.fn(async () => ZERO_WORD),
      readContract: vi.fn(async ({ functionName }: { functionName: string }) => reads[functionName]),
    };
    const events: string[] = [];
    const write = vi.fn(async () => {
      events.push("write");
    });
    const deploy = vi.fn(async () => {
      events.push("deploy");
      return guard;
    });
    await setupTreasuryGuardStep(
      { publicClient: publicClient as never, write, deploy, connected: DEPLOYER },
      { ...common, onGuardDeployed: (address: `0x${string}`) => events.push(`persist:${address}`) },
    );
    expect(events.slice(0, 3)).toEqual(["deploy", `persist:${guard}`, "write"]);
  });

  it("resumes an interrupted setup with the recorded guard: no replacement guard, only the missing transactions", async () => {
    const installed = { module: false, tx: false };
    const reads: Record<string, unknown> = { guard: "0x0000000000000000000000000000000000000000", timelock: "0x0000000000000000000000000000000000000000" };
    const publicClient = {
      getBytecode: vi.fn(async () => "0x6001"),
      getStorageAt: vi.fn(async ({ slot }: { slot: string }) => {
        if (slot.startsWith("0xb104")) return installed.module ? word(guard) : ZERO_WORD;
        if (slot.startsWith("0x4a20")) return installed.tx ? word(guard) : ZERO_WORD;
        return ZERO_WORD;
      }),
      readContract: vi.fn(async ({ functionName }: { functionName: string }) => reads[functionName]),
    };
    const moduleGuardSelector = encodeFunctionData({ abi: SAFE_ABI, functionName: "setModuleGuard", args: [guard] }).slice(0, 10);
    let persisted: string | undefined;
    // first attempt: the module guard lands, then the wallet rejects the transaction-guard install
    const failingWrite = vi.fn(async (action: { args: readonly unknown[] }) => {
      if (String(action.args[2]).startsWith(moduleGuardSelector)) {
        installed.module = true;
        return;
      }
      throw new Error("User rejected the request");
    });
    const deploy = vi.fn(async () => guard);
    await expect(
      setupTreasuryGuardStep(
        { publicClient: publicClient as never, write: failingWrite as never, deploy, connected: DEPLOYER },
        { ...common, onGuardDeployed: (address: `0x${string}`) => { persisted = address; } },
      ),
    ).rejects.toThrow(/rejected/);
    expect(persisted).toBe(guard);
    expect(deploy).toHaveBeenCalledTimes(1);

    // resume with the persisted guard: nothing is redeployed and the already-installed module guard is not sent again
    const write = vi.fn(async (action: { functionName: string }) => {
      if (action.functionName === "execTransaction") installed.tx = true;
    });
    const resumed = await setupTreasuryGuardStep(
      { publicClient: publicClient as never, write: write as never, deploy, connected: DEPLOYER },
      { ...common, existingGuard: persisted as `0x${string}` },
    );
    expect(resumed.guard).toBe(guard);
    expect(deploy).toHaveBeenCalledTimes(1);
    const sent = write.mock.calls.map(([a]: any[]) => (a.functionName === "execTransaction" ? `safe:${String(a.args[2]).slice(0, 10)}` : a.functionName));
    expect(sent).not.toContain(`safe:${moduleGuardSelector}`);
    expect(sent[0]).toMatch(/^safe:/);
  });
});
