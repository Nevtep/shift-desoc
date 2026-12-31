import { type Abi, type PublicClient, type TransactionReceipt, encodeDeployData, encodeFunctionData, getAddress, keccak256, zeroAddress } from "viem";

import { ACCESS_MANAGED_AUTHORITY_ABI, BOOTSTRAP_COORDINATOR_ABI, SAFE_HANDOFF_HELPER_ABI, TREASURY_ADAPTER_ABI } from "./compiled-abis";
import {
  SAFE_ABI,
  SAFE_GUARD_SLOT,
  SAFE_MODULE_GUARD_SLOT,
  type SafeCodeHashes,
  type SafeInfra,
  assertSafeConfig,
  assertSafeInfraCodeHashes,
  buildSetupData,
  predictSafeAddress,
  preValidatedSignature,
  treasurySaltNonce,
} from "./safe-treasury";
import type { DeploymentRunAddresses } from "./types";

/**
 * SHI-245/SHI-303/SHI-443: the wizard's steps that create the treasury Safe and its guard through the
 * BootstrapCoordinator, expressed against an injected sender so the executor keeps owning wallet, nonce and confirmation
 * handling (and these steps stay testable without a wallet). Every step reads the chain first and sends at most one
 * transaction, so a resumed run never repeats it.
 */
export type SafeStepDeps = {
  publicClient: PublicClient;
  connected: `0x${string}`;
  write: (action: { address: `0x${string}`; abi: Abi; functionName: string; args: readonly unknown[] }) => Promise<TransactionReceipt | void>;
};

const lower = (value: string) => value.toLowerCase();
const isZero = (value: string) => lower(value) === zeroAddress;

async function hasCode(publicClient: PublicClient, address: `0x${string}`): Promise<boolean> {
  const code = await publicClient.getBytecode({ address });
  return Boolean(code && code !== "0x");
}

async function readSlotAddress(publicClient: PublicClient, safe: `0x${string}`, slot: `0x${string}`): Promise<string> {
  const word = (await publicClient.getStorageAt({ address: safe, slot })) ?? `0x${"00".repeat(32)}`;
  return getAddress(`0x${word.slice(-40)}`);
}

async function hasGuard(publicClient: PublicClient, safe: `0x${string}`): Promise<boolean> {
  const guards = await Promise.all([SAFE_GUARD_SLOT, SAFE_MODULE_GUARD_SLOT].map((slot) => readSlotAddress(publicClient, safe, slot)));
  return guards.some((guard) => !isZero(guard));
}

/** The helper that every guard pins, from the coordinator that created it, checked against the compiled one. */
export async function readHandoffHelper(
  publicClient: PublicClient,
  coordinator: `0x${string}`,
  deployedBytecode: `0x${string}`,
): Promise<`0x${string}`> {
  const helper = (await publicClient
    .readContract({ address: coordinator, abi: BOOTSTRAP_COORDINATOR_ABI, functionName: "handoffHelper" })
    .catch((cause) => {
      throw new Error(`The BootstrapCoordinator ${coordinator} did not answer which SafeHandoffHelper it uses. Check that NEXT_PUBLIC_BOOTSTRAP_COORDINATOR is the current one.`, { cause });
    })) as `0x${string}`;
  const code = await publicClient.getBytecode({ address: helper });
  if (!code || lower(keccak256(code)) !== lower(keccak256(deployedBytecode))) {
    throw new Error("SafeHandoffHelper code hash does not match the compiled artifact: refusing to create the treasury");
  }
  return helper;
}

export type PreparedCommunity = { accessManager: `0x${string}`; treasurySafe?: `0x${string}` };

/**
 * Creates the AccessManager and the community treasury Safe, at its deterministic address, in one transaction. Owners of
 * the Safe = [connected], threshold 1. What an earlier attempt of this run created is verified and used.
 */
export async function prepareCommunityStep(
  deps: SafeStepDeps,
  input: {
    coordinator: `0x${string}`;
    accessManagerCode: `0x${string}`;
    prepared?: PreparedCommunity;
    /** Absent with an EOA treasury. */
    safe?: { infra: SafeInfra; codeHashes: SafeCodeHashes; communityId: bigint };
    /** The Safe that this run will use already exists: the receipt will not name it. */
    onExistingSafe?: (safe: `0x${string}`) => void;
    readPrepared: (receipt: TransactionReceipt) => PreparedCommunity | undefined;
  },
): Promise<PreparedCommunity> {
  const { publicClient, connected } = deps;
  const expectation = input.safe && safeExpectation(input.safe.infra, connected);
  let prepared = input.prepared;
  if (!prepared) {
    const safe = input.safe && (await planTreasurySafe(deps, input.safe));
    if (safe?.exists) input.onExistingSafe?.(safe.address);
    const receipt = await deps.write({
      address: input.coordinator,
      abi: BOOTSTRAP_COORDINATOR_ABI,
      functionName: "prepareCommunity",
      args:
        safe && !safe.exists
          ? [input.accessManagerCode, input.safe!.infra.safeProxyFactory, input.safe!.infra.safeL2, safe.setup, safe.nonce]
          : [input.accessManagerCode, zeroAddress, zeroAddress, "0x", 0n],
    });
    const created = receipt ? input.readPrepared(receipt) : undefined;
    if (!created) throw new Error("The transaction receipt does not say which AccessManager was created. Use Resume.");
    prepared = { accessManager: created.accessManager, ...(safe ? { treasurySafe: safe.address } : {}) };
  }
  if (!expectation) return { accessManager: prepared.accessManager };
  const treasurySafe = prepared.treasurySafe ?? (await planTreasurySafe(deps, input.safe!)).address;
  await assertSafeConfig(publicClient, treasurySafe, expectation);
  return { accessManager: prepared.accessManager, treasurySafe };
}

const safeExpectation = (infra: SafeInfra, owner: `0x${string}`) =>
  ({ singleton: infra.safeL2, owners: [owner], threshold: 1, fallbackHandler: infra.fallbackHandler }) as const;

async function planTreasurySafe(
  { publicClient, connected }: SafeStepDeps,
  { infra, codeHashes, communityId }: { infra: SafeInfra; codeHashes: SafeCodeHashes; communityId: bigint },
) {
  await assertSafeInfraCodeHashes(publicClient, infra, codeHashes);
  const setup = buildSetupData([connected], 1, infra.fallbackHandler);
  let attempt = 0;
  let nonce = treasurySaltNonce(communityId);
  let address = await predictSafeAddress(publicClient, infra, setup, nonce);
  // Only its owner can install a guard, so that Safe belongs to another deploy of this wallet: it stays as it is
  while (await hasGuard(publicClient, address)) {
    nonce = treasurySaltNonce(communityId, ++attempt);
    address = await predictSafeAddress(publicClient, infra, setup, nonce);
  }
  const exists = await hasCode(publicClient, address);
  // A pre-deployed proxy at the predicted address (hostile or from an interrupted run) is verified before it is used.
  if (exists) await assertSafeConfig(publicClient, address, safeExpectation(infra, connected));
  return { address, setup, nonce, exists };
}

async function execAsOwner(deps: SafeStepDeps, safe: `0x${string}`, to: `0x${string}`, data: `0x${string}`, operation: 0 | 1) {
  await deps.write({
    address: safe,
    abi: SAFE_ABI,
    functionName: "execTransaction",
    args: [to, 0n, data, operation, 0n, 0n, 0n, zeroAddress, zeroAddress, preValidatedSignature(deps.connected)],
  });
}

/**
 * The Safe creates its guard and installs it, in one transaction signed by its owner. With `newOwner` it also leaves that
 * account as the only owner. Returns the guard, also when it was already installed.
 */
export async function installTreasuryGuardStep(
  deps: SafeStepDeps,
  input: {
    coordinator: `0x${string}`;
    safe: `0x${string}`;
    communityId: bigint;
    accessManager: `0x${string}`;
    adapter: `0x${string}`;
    paramController: `0x${string}`;
    helper: `0x${string}`;
    helperCodehash: `0x${string}`;
    guardArtifact: { abi: Abi; bytecode: `0x${string}` };
    newOwner?: `0x${string}`;
  },
): Promise<`0x${string}`> {
  const { publicClient } = deps;
  const readGuards = () => Promise.all([SAFE_MODULE_GUARD_SLOT, SAFE_GUARD_SLOT].map((slot) => readSlotAddress(publicClient, input.safe, slot)));
  let [moduleGuard, guard] = await readGuards();
  if (isZero(guard) && isZero(moduleGuard)) {
    const guardInitCode = encodeDeployData({
      abi: input.guardArtifact.abi,
      bytecode: input.guardArtifact.bytecode,
      args: [input.safe, input.communityId, input.accessManager, input.adapter, input.paramController, input.helper, input.helperCodehash],
    });
    const install = encodeFunctionData({
      abi: BOOTSTRAP_COORDINATOR_ABI,
      functionName: "installTreasuryGuard",
      args: [guardInitCode, input.newOwner ?? zeroAddress],
    });
    await execAsOwner(deps, input.safe, input.coordinator, install, 1);
    [moduleGuard, guard] = await readGuards();
  }
  if (isZero(guard) || lower(guard) !== lower(moduleGuard)) {
    throw new Error(`The treasury Safe ${input.safe} does not have its guard installed. Use Resume.`);
  }
  // Two deployments of the same wallet can start with the same Safe: the first one that installs its guard keeps it
  const authority = (await publicClient.readContract({ address: guard as `0x${string}`, abi: ACCESS_MANAGED_AUTHORITY_ABI, functionName: "authority" })) as string;
  if (lower(authority) !== lower(input.accessManager)) {
    throw new Error(`The treasury Safe ${input.safe} already has the guard of another deployment. Start a new one.`);
  }
  return guard as `0x${string}`;
}

/** The guard is installed and bound, and with `governance` the timelock already owns the Safe alone. */
export async function readTreasuryProblems(publicClient: PublicClient, run: DeploymentRunAddresses, governance: boolean): Promise<string[]> {
  const { treasurySafe, treasuryGuard, treasuryAdapter, timelock } = run;
  if (!treasurySafe || !treasuryAdapter) return [];
  const [bound, owners, threshold] = await Promise.all([
    publicClient.readContract({ address: treasuryAdapter, abi: TREASURY_ADAPTER_ABI, functionName: "guard" }),
    publicClient.readContract({ address: treasurySafe, abi: SAFE_ABI, functionName: "getOwners" }),
    publicClient.readContract({ address: treasurySafe, abi: SAFE_ABI, functionName: "getThreshold" }),
  ]);
  const same = (a: unknown, b: unknown) => lower(String(a)) === lower(String(b));
  const ownedByTimelock = (owners as readonly string[]).length === 1 && same((owners as readonly string[])[0], timelock) && threshold === 1n;
  return [
    ...(treasuryGuard && same(bound, treasuryGuard) ? [] : ["treasury guard not connected"]),
    ...(governance && !ownedByTimelock ? ["treasury Safe not owned only by the timelock"] : []),
  ];
}

/** Delegatecalls SafeHandoffHelper.completeHandoff(timelock): owners end [timelock], threshold 1. Skipped when already done. */
export async function completeTreasuryHandoff(
  deps: SafeStepDeps,
  input: { safe: `0x${string}`; helper: `0x${string}`; timelock: `0x${string}` },
): Promise<void> {
  const read = async () => {
    const owners = (await deps.publicClient.readContract({ address: input.safe, abi: SAFE_ABI, functionName: "getOwners" })) as readonly string[];
    const threshold = Number(await deps.publicClient.readContract({ address: input.safe, abi: SAFE_ABI, functionName: "getThreshold" }));
    return { owners, threshold };
  };
  const done = (state: { owners: readonly string[]; threshold: number }) =>
    state.owners.length === 1 && lower(state.owners[0]) === lower(input.timelock) && state.threshold === 1;
  if (done(await read())) return;
  await execAsOwner(deps, input.safe, input.helper, encodeFunctionData({ abi: SAFE_HANDOFF_HELPER_ABI, functionName: "completeHandoff", args: [input.timelock] }), 1);
  const after = await read();
  if (!done(after)) {
    throw new Error(`Treasury Safe handoff did not leave the timelock as the only owner (owners: ${after.owners.join(",")}, threshold ${after.threshold})`);
  }
}
