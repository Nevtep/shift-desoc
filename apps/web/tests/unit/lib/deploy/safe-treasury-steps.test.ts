import { describe, expect, it, vi } from "vitest";
import { decodeFunctionData, encodeDeployData, getAddress, keccak256, zeroAddress, type Abi } from "viem";

import { BOOTSTRAP_COORDINATOR_ABI } from "../../../../lib/deploy/compiled-abis";
import { buildSetupData, predictSafeAddress, treasurySaltNonce } from "../../../../lib/deploy/safe-treasury";
import { completeTreasuryHandoff, installTreasuryGuardStep, prepareCommunityStep, readHandoffHelper } from "../../../../lib/deploy/safe-treasury-steps";

const COORDINATOR = getAddress("0x9900000000000000000000000000000000000099");
const MANAGER = getAddress("0x6666666666666666666666666666666666666666");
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

describe("prepareCommunityStep (SHI-245, SHI-443)", () => {
  const SETUP = buildSetupData([DEPLOYER], 1, INFRA.fallbackHandler);
  const prepare = (client: unknown, write: unknown, input: Partial<Parameters<typeof prepareCommunityStep>[1]> = {}) =>
    prepareCommunityStep(
      { publicClient: client as never, write: write as never, connected: DEPLOYER },
      {
        coordinator: COORDINATOR,
        accessManagerCode: "0x6005",
        safe: { infra: INFRA, codeHashes: HASHES, communityId: 5n },
        readPrepared: () => ({ accessManager: MANAGER }),
        ...input,
      },
    );
  const receipt = { logs: [] };

  it("creates the AccessManager and the Safe with the deterministic salt when no code exists yet, then verifies it", async () => {
    const { client, safeAddress } = fakeClient({});
    safeAddress.value = await predicted(client as never);
    const write = vi.fn(async () => {
      // after the creation tx the proxy has code
      (client.getBytecode as any).mockImplementation(async ({ address }: { address: string }) => {
        const hit = (Object.entries(INFRA) as [keyof typeof CODE, string][]).find(([, a]) => a.toLowerCase() === address.toLowerCase());
        return hit ? CODE[hit[0]] : "0x6004";
      });
      return receipt;
    });
    const result = await prepare(client, write);
    expect(result).toEqual({ accessManager: MANAGER, treasurySafe: safeAddress.value });
    expect(write).toHaveBeenCalledTimes(1);
    expect((write.mock.calls as any[][])[0][0]).toMatchObject({
      address: COORDINATOR,
      functionName: "prepareCommunity",
      args: ["0x6005", INFRA.safeProxyFactory, INFRA.safeL2, SETUP, treasurySaltNonce(5)],
    });
  });

  it("creates only the AccessManager when the Safe already exists, or with an EOA treasury", async () => {
    const { client, safeAddress } = fakeClient({ safeExists: true });
    safeAddress.value = await predicted(client as never);
    const write = vi.fn(async () => receipt);
    expect(await prepare(client, write)).toEqual({ accessManager: MANAGER, treasurySafe: safeAddress.value });
    expect(await prepare(client, write, { safe: undefined })).toEqual({ accessManager: MANAGER });
    for (const [call] of write.mock.calls as any[][]) expect(call.args).toEqual(["0x6005", zeroAddress, zeroAddress, "0x", 0n]);
  });

  it("sends nothing when an earlier attempt already created them", async () => {
    const { client, safeAddress } = fakeClient({ safeExists: true });
    safeAddress.value = await predicted(client as never);
    const write = vi.fn();
    const both = { accessManager: MANAGER, treasurySafe: safeAddress.value as `0x${string}` };
    expect(await prepare(client, write, { prepared: both })).toEqual(both);
    expect(await prepare(client, write, { prepared: { accessManager: MANAGER } })).toEqual(both);
    expect(write).not.toHaveBeenCalled();
  });

  it("does not guess the AccessManager when the receipt does not name it", async () => {
    const { client } = fakeClient({});
    await expect(prepare(client, vi.fn(async () => receipt), { readPrepared: () => undefined })).rejects.toThrow(/Use Resume/);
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
    const write = vi.fn(async () => {
      created.add(second);
      return receipt;
    });
    const provision = () => prepare(client, write);
    expect((await provision()).treasurySafe).toBe(second);
    expect((await provision()).treasurySafe).toBe(second);
    const factories = (write.mock.calls as any[][]).map(([call]) => call.args[1]);
    expect(factories).toEqual([INFRA.safeProxyFactory, zeroAddress]); // the second run finds the Safe
  });

  it("refuses a pre-deployed Safe owned by someone else, before sending anything", async () => {
    const { client, safeAddress } = fakeClient({ safeExists: true, owners: ["0x9999999999999999999999999999999999999999"] });
    safeAddress.value = await predicted(client as never);
    const write = vi.fn();
    await expect(prepare(client, write)).rejects.toThrow(/owners mismatch/);
    expect(write).not.toHaveBeenCalled();
  });

  it("refuses Safe contracts whose code hash is not the recorded one, before creating anything", async () => {
    const { client } = fakeClient({});
    const write = vi.fn();
    await expect(
      prepare(client, write, { safe: { infra: INFRA, codeHashes: { ...HASHES, safeL2: keccak256("0x00") }, communityId: 5n } }),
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
      prepare(client, write),
    ).rejects.toThrow(`Safe's TokenCallbackHandler (${INFRA.fallbackHandler}) has no code on this network, so the treasury cannot be created.`);
    document.cookie = "shift_locale=; max-age=0";
    expect(write).not.toHaveBeenCalled();
  });
});

describe("installTreasuryGuardStep and completeTreasuryHandoff", () => {
  const guard = getAddress("0x3333333333333333333333333333333333333333");
  const helper = getAddress("0x4444444444444444444444444444444444444444");
  const guardAbi = [
    { type: "constructor", stateMutability: "nonpayable", inputs: ["address", "uint256", "address", "address", "address", "address", "bytes32"].map((type) => ({ type, name: "" })) },
  ] as unknown as Abi;
  const common = {
    coordinator: COORDINATOR,
    safe: getAddress("0x5555555555555555555555555555555555555555"),
    communityId: 5n,
    accessManager: MANAGER,
    adapter: getAddress("0x7777777777777777777777777777777777777777"),
    paramController: getAddress("0x8888888888888888888888888888888888888888"),
    helper,
    helperCodehash: keccak256("0x00") as `0x${string}`,
    guardArtifact: { abi: guardAbi, bytecode: "0x60" as `0x${string}` },
  };
  /** A Safe with these guards, and the one that the transaction installs. */
  function safe(guards: { module: string; tx: string }, o: { installs?: boolean; authority?: string } = {}) {
    const publicClient = {
      getStorageAt: vi.fn(async ({ slot }: { slot: string }) => word(slot.startsWith("0xb104") ? guards.module : guards.tx)),
      readContract: vi.fn(async () => o.authority ?? MANAGER),
    };
    const write = vi.fn(async () => {
      if (o.installs !== false) Object.assign(guards, { module: guard, tx: guard });
    });
    return { deps: { publicClient: publicClient as never, write, connected: DEPLOYER }, calls: write.mock.calls as any[][] };
  }
  const none = () => ({ module: zeroAddress as string, tx: zeroAddress as string });

  it.each([
    ["keeps the owner", undefined, zeroAddress],
    ["leaves the timelock as the only owner", TIMELOCK, TIMELOCK],
  ])("installs the guard in one transaction that the Safe delegates to the coordinator, and %s", async (_name, newOwner, expected) => {
    const { deps, calls } = safe(none());
    expect(await installTreasuryGuardStep(deps, { ...common, newOwner })).toBe(guard);
    expect(await installTreasuryGuardStep(deps, { ...common, newOwner })).toBe(guard); // a second run sends nothing
    expect(calls).toHaveLength(1);
    const { address, functionName, args } = calls[0][0];
    expect([address, functionName, args[0], args[1], args[3]]).toEqual([common.safe, "execTransaction", COORDINATOR, 0n, 1]); // 1 = DelegateCall
    expect(decodeFunctionData({ abi: BOOTSTRAP_COORDINATOR_ABI, data: args[2] })).toEqual({
      functionName: "installTreasuryGuard",
      args: [
        encodeDeployData({
          abi: guardAbi,
          bytecode: "0x60",
          args: [common.safe, 5n, MANAGER, common.adapter, common.paramController, helper, common.helperCodehash],
        } as never),
        expected,
      ],
    });
  });

  it("stops when the transaction left the Safe without its two guards", async () => {
    await expect(installTreasuryGuardStep(safe(none(), { installs: false }).deps, common)).rejects.toThrow(/does not have its guard installed/);
    const half = safe({ module: guard, tx: zeroAddress });
    await expect(installTreasuryGuardStep(half.deps, common)).rejects.toThrow(/does not have its guard installed/);
    expect(half.calls).toHaveLength(0);
  });

  it("refuses a Safe that has the guard of another community", async () => {
    const other = safe({ module: guard, tx: guard }, { authority: TIMELOCK });
    await expect(installTreasuryGuardStep(other.deps, common)).rejects.toThrow(/already has the guard of another deployment/);
    expect(other.calls).toHaveLength(0);
  });

  it("takes the helper from the coordinator only when its code is the compiled one", async () => {
    const read = (code: string | undefined, answers = true) =>
      readHandoffHelper(
        { getBytecode: async () => code, readContract: async () => (answers ? helper : Promise.reject(new Error("no function"))) } as never,
        COORDINATOR,
        "0x6001",
      );
    expect(await read("0x6001")).toBe(helper);
    await expect(read("0x6002")).rejects.toThrow(/does not match the compiled artifact/);
    await expect(read(undefined)).rejects.toThrow(/does not match the compiled artifact/);
    await expect(read("0x6001", false)).rejects.toThrow(/NEXT_PUBLIC_BOOTSTRAP_COORDINATOR/);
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
    const write = vi.fn(async (_action: { args: readonly unknown[] }) => {
      owners.value = [TIMELOCK];
    });
    const deps = { publicClient: publicClient as never, write, connected: DEPLOYER };
    await completeTreasuryHandoff(deps, { safe: common.safe, helper, timelock: TIMELOCK });
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][0]).toMatchObject({ address: common.safe, functionName: "execTransaction" });
    expect(write.mock.calls[0][0].args[3]).toBe(1); // operation = DelegateCall
    await completeTreasuryHandoff(deps, { safe: common.safe, helper, timelock: TIMELOCK });
    expect(write).toHaveBeenCalledTimes(1);
  });
});
