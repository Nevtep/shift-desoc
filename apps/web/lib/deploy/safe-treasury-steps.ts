import { type Abi, type PublicClient, encodeFunctionData, getAddress, keccak256, zeroAddress } from "viem";

import { SAFE_HANDOFF_HELPER_ABI, TREASURY_ADAPTER_ABI, TREASURY_POLICY_GUARD_ABI } from "./compiled-abis";
import {
  SAFE_ABI,
  SAFE_GUARD_SLOT,
  SAFE_MODULE_GUARD_SLOT,
  SAFE_PROXY_FACTORY_ABI,
  type SafeCodeHashes,
  type SafeInfra,
  assertSafeConfig,
  assertSafeInfraCodeHashes,
  buildSetupData,
  predictSafeAddress,
  preValidatedSignature,
  treasurySaltNonce,
} from "./safe-treasury";

/**
 * SHI-245/SHI-303: the wizard's Safe treasury steps, expressed against two injected senders so the executor keeps owning
 * wallet, nonce and confirmation handling (and these steps stay testable without a wallet). Every step reads the chain
 * first and only sends what is missing, so a resumed run never repeats a transaction.
 */
export type SafeStepDeps = {
  publicClient: PublicClient;
  connected: `0x${string}`;
  write: (action: { address: `0x${string}`; abi: Abi; functionName: string; args: readonly unknown[] }) => Promise<void>;
  deploy: (action: { abi: Abi; bytecode: `0x${string}`; args: readonly unknown[] }) => Promise<`0x${string}`>;
};

const REDEEM_SELECTOR = "0xdb006a75" as const; // redeem(uint256)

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

/** Creates (or reuses) the community treasury Safe at its deterministic address; owners = [connected], threshold 1. */
export async function provisionTreasurySafeStep(
  deps: SafeStepDeps,
  input: { infra: SafeInfra; codeHashes: SafeCodeHashes; communityId: bigint },
): Promise<{ safe: `0x${string}`; created: boolean }> {
  const { publicClient, connected } = deps;
  const { infra, communityId } = input;
  await assertSafeInfraCodeHashes(publicClient, infra, input.codeHashes);
  const setup = buildSetupData([connected], 1, infra.fallbackHandler);
  const nonce = treasurySaltNonce(communityId);
  const safe = await predictSafeAddress(publicClient, infra, setup, nonce);
  const expectation = { singleton: infra.safeL2, owners: [connected], threshold: 1, fallbackHandler: infra.fallbackHandler } as const;
  if (await hasCode(publicClient, safe)) {
    // A pre-deployed proxy at the predicted address (hostile or from an interrupted run) is verified before reuse.
    await assertSafeConfig(publicClient, safe, expectation);
    return { safe, created: false };
  }
  await deps.write({
    address: infra.safeProxyFactory,
    abi: SAFE_PROXY_FACTORY_ABI as unknown as Abi,
    functionName: "createProxyWithNonce",
    args: [infra.safeL2, setup, nonce],
  });
  await assertSafeConfig(publicClient, safe, expectation);
  return { safe, created: true };
}

/** Returns the SafeHandoffHelper to pin in the guard: a configured/previous one is hash-checked, otherwise one is deployed. */
export async function ensureHandoffHelperStep(
  deps: SafeStepDeps,
  input: { existing?: `0x${string}` | null; artifact: { abi: Abi; bytecode: `0x${string}`; deployedBytecode: `0x${string}` } },
): Promise<{ helper: `0x${string}`; helperCodehash: `0x${string}`; deployed: boolean }> {
  const helperCodehash = keccak256(input.artifact.deployedBytecode);
  if (input.existing && isZero(input.existing) === false) {
    const code = await deps.publicClient.getBytecode({ address: input.existing });
    if (!code || code === "0x") throw new Error(`SafeHandoffHelper ${input.existing} has no code on this chain`);
    if (lower(keccak256(code)) !== lower(helperCodehash)) {
      throw new Error("SafeHandoffHelper code hash does not match the compiled artifact: refusing to deploy the guard");
    }
    return { helper: input.existing, helperCodehash, deployed: false };
  }
  const helper = await deps.deploy({ abi: input.artifact.abi, bytecode: input.artifact.bytecode, args: [] });
  const code = await deps.publicClient.getBytecode({ address: helper });
  if (!code || lower(keccak256(code)) !== lower(helperCodehash)) {
    throw new Error("Deployed SafeHandoffHelper does not match the compiled artifact: refusing to deploy the guard");
  }
  return { helper, helperCodehash, deployed: true };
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
 * Deploys the guard (or reuses the recorded one), installs it on the Safe (module guard FIRST, then the transaction guard),
 * points the adapter at it, allow-lists the community token and its single `redeem` call, and binds the timelock.
 */
export async function setupTreasuryGuardStep(
  deps: SafeStepDeps,
  input: {
    safe: `0x${string}`;
    communityId: bigint;
    accessManager: `0x${string}`;
    adapter: `0x${string}`;
    paramController: `0x${string}`;
    communityToken: `0x${string}`;
    timelock: `0x${string}`;
    helper: `0x${string}`;
    helperCodehash: `0x${string}`;
    guardArtifact: { abi: Abi; bytecode: `0x${string}` };
    existingGuard?: `0x${string}`;
    /** Called right after the guard is deployed and before any install transaction, so a resume can reuse it. */
    onGuardDeployed?: (guard: `0x${string}`) => void;
  },
): Promise<{ guard: `0x${string}`; deployed: boolean }> {
  const { publicClient } = deps;
  let guard = input.existingGuard;
  let deployed = false;
  if (!guard || !(await hasCode(publicClient, guard))) {
    guard = await deps.deploy({
      abi: input.guardArtifact.abi,
      bytecode: input.guardArtifact.bytecode,
      args: [input.safe, input.communityId, input.accessManager, input.adapter, input.paramController, input.helper, input.helperCodehash],
    });
    deployed = true;
    input.onGuardDeployed?.(guard);
  }

  // First install is unguarded by construction: module guard first, then the transaction guard.
  if (lower(await readSlotAddress(publicClient, input.safe, SAFE_MODULE_GUARD_SLOT)) !== lower(guard)) {
    await execAsOwner(deps, input.safe, input.safe, encodeFunctionData({ abi: SAFE_ABI, functionName: "setModuleGuard", args: [guard] }), 0);
  }
  if (lower(await readSlotAddress(publicClient, input.safe, SAFE_GUARD_SLOT)) !== lower(guard)) {
    await execAsOwner(deps, input.safe, input.safe, encodeFunctionData({ abi: SAFE_ABI, functionName: "setGuard", args: [guard] }), 0);
  }

  const adapterGuard = (await publicClient.readContract({ address: input.adapter, abi: TREASURY_ADAPTER_ABI, functionName: "guard" })) as string;
  if (lower(adapterGuard) !== lower(guard)) {
    await deps.write({ address: input.adapter, abi: TREASURY_ADAPTER_ABI, functionName: "setGuard", args: [guard] });
  }
  // D3: the community token is a treasury token and the Safe may redeem it for the stablecoin through one registered call.
  const tokenAllowed = await publicClient.readContract({ address: input.adapter, abi: TREASURY_ADAPTER_ABI, functionName: "tokenAllowed", args: [input.communityToken] });
  if (!tokenAllowed) {
    await deps.write({ address: input.adapter, abi: TREASURY_ADAPTER_ABI, functionName: "setTokenAllowed", args: [input.communityToken, true] });
  }
  const redeemAllowed = await publicClient.readContract({
    address: input.adapter,
    abi: TREASURY_ADAPTER_ABI,
    functionName: "callAllowed",
    args: [input.communityToken, REDEEM_SELECTOR],
  });
  if (!redeemAllowed) {
    await deps.write({ address: input.adapter, abi: TREASURY_ADAPTER_ABI, functionName: "setCallAllowed", args: [input.communityToken, REDEEM_SELECTOR, true] });
  }
  const boundTimelock = (await publicClient.readContract({ address: guard, abi: TREASURY_POLICY_GUARD_ABI, functionName: "timelock" })) as string;
  if (isZero(boundTimelock)) {
    await deps.write({ address: guard, abi: TREASURY_POLICY_GUARD_ABI, functionName: "bindTimelock", args: [input.timelock] });
  }
  return { guard, deployed };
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
