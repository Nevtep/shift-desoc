import { getChain } from "../chains/registry";
import {
  type Abi,
  type PublicClient,
  encodeAbiParameters,
  encodeFunctionData,
  encodePacked,
  getAddress,
  getContractAddress,
  keccak256,
  zeroAddress,
} from "viem";

import safeDeployments from "../../../../config/safe-deployments.json";
import { getWizardPrereqsI18n } from "./i18n-wizard-prereqs";
import safeProxyFactoryAbi from "./safe-proxy-factory.abi.json" assert { type: "json" };
import isafeArtifact from "../../abis/ISafe.json" assert { type: "json" };

/**
 * SHI-245/SHI-303: Safe v1.5.0 provisioning for the deploy wizard. Pure viem, mirrors scripts/hardhat/safe-provisioning.ts
 * (a test pins both implementations to the same salt, setup data and signature encoding).
 */

export const SAFE_ABI = isafeArtifact.abi as Abi;

/** SafeProxyFactory is third-party code (not in contracts/), so the two functions the wizard calls live in a small JSON ABI. */
export const SAFE_PROXY_FACTORY_ABI = safeProxyFactoryAbi as Abi;

export const SAFE_HANDOFF_HELPER_FUNCTION = "completeHandoff";

export const SAFE_GUARD_SLOT = "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8" as const;
export const SAFE_FALLBACK_HANDLER_SLOT = "0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5" as const;
export const SAFE_MODULE_GUARD_SLOT = "0xb104e0b93118902c651344349b610029d694cfdec91c589c91ebafbcd0289947" as const;

/** Production networks stay refused for every Safe step until an independent audit of the guard exists (SHI-244 S21). */
export function assertSafeFlowChainAllowed(chainId: number): void {
  const chain = getChain(chainId);
  if (chain?.isProduction) {
    throw new Error(`Safe treasury flow is refused on ${chain.name} (chain ${chainId}) until an independent audit of the guard exists (SHI-244 S21)`);
  }
}

export type SafeInfra = {
  safeL2: `0x${string}`;
  safeProxyFactory: `0x${string}`;
  /** TokenCallbackHandler: token callbacks only, NO EIP-1271. */
  fallbackHandler: `0x${string}`;
};

export type SafeCodeHashes = { safeL2: `0x${string}`; safeProxyFactory: `0x${string}`; fallbackHandler: `0x${string}` };

export type SafeChainConstants = SafeInfra & { codeHashes: SafeCodeHashes; safeHandoffHelper: `0x${string}` | null };

type RawChain = Record<string, { address: string; codeHash: string } | string | null>;

export function loadSafeConstants(chainId: number): SafeChainConstants {
  assertSafeFlowChainAllowed(chainId);
  const chain = (safeDeployments.chains as Record<string, RawChain>)[String(chainId)];
  if (!chain) throw new Error(`No canonical Safe v1.5.0 deployment recorded for chain ${chainId}`);
  const pick = (key: string) => {
    const entry = chain[key];
    if (!entry || typeof entry === "string") throw new Error(`Safe constants for chain ${chainId} miss ${key}`);
    return entry;
  };
  const helper = chain.safeHandoffHelper as string | null | undefined;
  return {
    safeL2: getAddress(pick("safeL2").address),
    safeProxyFactory: getAddress(pick("safeProxyFactory").address),
    fallbackHandler: getAddress(pick("tokenCallbackHandler").address),
    codeHashes: {
      safeL2: pick("safeL2").codeHash as `0x${string}`,
      safeProxyFactory: pick("safeProxyFactory").codeHash as `0x${string}`,
      fallbackHandler: pick("tokenCallbackHandler").codeHash as `0x${string}`,
    },
    safeHandoffHelper: helper ? getAddress(helper) : null,
  };
}

/**
 * Salt nonce of the community treasury Safe: uint256(keccak256(abi.encode(communityId, "treasury"))), and with the number
 * of the attempt at the end when the Safes of the earlier ones are already in use.
 */
export function treasurySaltNonce(communityId: number | bigint, attempt = 0): bigint {
  const base = [{ type: "uint256" }, { type: "string" }] as const;
  const encoded =
    attempt === 0
      ? encodeAbiParameters(base, [BigInt(communityId), "treasury"])
      : encodeAbiParameters([...base, { type: "uint256" }], [BigInt(communityId), "treasury", BigInt(attempt)]);
  return BigInt(keccak256(encoded));
}

export function buildSetupData(owners: readonly `0x${string}`[], threshold: number, fallbackHandler: `0x${string}`): `0x${string}` {
  return encodeFunctionData({
    abi: SAFE_ABI,
    functionName: "setup",
    args: [owners, BigInt(threshold), zeroAddress, "0x", fallbackHandler, zeroAddress, 0n, zeroAddress],
  });
}

/** CREATE2 address of `SafeProxyFactory.createProxyWithNonce(singleton, setup, saltNonce)`. */
export async function predictSafeAddress(
  publicClient: PublicClient,
  infra: SafeInfra,
  setupData: `0x${string}`,
  saltNonce: bigint,
): Promise<`0x${string}`> {
  const creationCode = (await publicClient.readContract({
    address: infra.safeProxyFactory,
    abi: SAFE_PROXY_FACTORY_ABI,
    functionName: "proxyCreationCode",
  })) as `0x${string}`;
  return getContractAddress({
    opcode: "CREATE2",
    from: infra.safeProxyFactory,
    salt: keccak256(encodePacked(["bytes32", "uint256"], [keccak256(setupData), saltNonce])),
    bytecode: encodePacked(["bytes", "uint256"], [creationCode, BigInt(infra.safeL2)]),
  });
}

/** Pre-validated signature: bytes32(owner) | 0 | 0x01. The sender of execTransaction must be `owner`. */
export function preValidatedSignature(owner: `0x${string}`): `0x${string}` {
  return encodePacked(["bytes32", "bytes32", "uint8"], [`0x${"00".repeat(12)}${owner.slice(2)}`, `0x${"00".repeat(32)}`, 1]);
}

export type SafeExpectation = {
  singleton: `0x${string}`;
  owners: readonly `0x${string}`[];
  threshold: number;
  fallbackHandler: `0x${string}`;
  /** undefined = do not check; zeroAddress = must be unset. */
  guard?: `0x${string}`;
  moduleGuard?: `0x${string}`;
  noModules?: boolean;
};

const lower = (value: string) => value.toLowerCase();
const slotAddress = (word: `0x${string}`) => getAddress(`0x${word.slice(-40)}`);

/** Reads the live Safe and throws on any difference with `expected` (a pre-deployed hostile proxy fails here). */
export async function assertSafeConfig(publicClient: PublicClient, safe: `0x${string}`, expected: SafeExpectation): Promise<void> {
  const readSlot = async (slot: `0x${string}`) => {
    const word = await publicClient.getStorageAt({ address: safe, slot });
    return slotAddress((word ?? `0x${"00".repeat(32)}`) as `0x${string}`);
  };
  const singleton = await readSlot(`0x${"00".repeat(32)}`);
  if (lower(singleton) !== lower(expected.singleton)) throw new Error(`Safe singleton mismatch: ${singleton}`);
  const owners = (await publicClient.readContract({ address: safe, abi: SAFE_ABI, functionName: "getOwners" })) as readonly string[];
  const want = expected.owners.map(lower).sort();
  const have = owners.map(lower).sort();
  if (want.length !== have.length || want.some((owner, index) => owner !== have[index])) {
    throw new Error(`Safe owners mismatch: ${owners.join(",")}`);
  }
  const threshold = Number(await publicClient.readContract({ address: safe, abi: SAFE_ABI, functionName: "getThreshold" }));
  if (threshold !== expected.threshold) throw new Error(`Safe threshold mismatch: ${threshold}`);
  const fallback = await readSlot(SAFE_FALLBACK_HANDLER_SLOT);
  if (lower(fallback) !== lower(expected.fallbackHandler)) throw new Error(`Safe fallback handler mismatch: ${fallback}`);
  if (expected.guard !== undefined) {
    const guard = await readSlot(SAFE_GUARD_SLOT);
    if (lower(guard) !== lower(expected.guard)) throw new Error(`Safe guard mismatch: ${guard}`);
  }
  if (expected.moduleGuard !== undefined) {
    const guard = await readSlot(SAFE_MODULE_GUARD_SLOT);
    if (lower(guard) !== lower(expected.moduleGuard)) throw new Error(`Safe module guard mismatch: ${guard}`);
  }
  if (expected.noModules) {
    const [modules] = (await publicClient.readContract({
      address: safe,
      abi: SAFE_ABI,
      functionName: "getModulesPaginated",
      args: ["0x0000000000000000000000000000000000000001", 10n],
    })) as readonly [readonly string[], string];
    if (modules.length > 0) throw new Error(`Safe has enabled modules: ${modules.join(",")}`);
  }
}

const SAFE_CONTRACT_NAMES = { safeL2: "SafeL2", safeProxyFactory: "SafeProxyFactory", fallbackHandler: "TokenCallbackHandler" } as const;

/** Verifies that the canonical Safe contracts carry the recorded runtime code hashes. */
export async function assertSafeInfraCodeHashes(publicClient: PublicClient, infra: SafeInfra, hashes: SafeCodeHashes): Promise<void> {
  for (const key of ["safeL2", "safeProxyFactory", "fallbackHandler"] as const) {
    const code = await publicClient.getBytecode({ address: infra[key] });
    if (!code || code === "0x") throw new Error(getWizardPrereqsI18n().safeWithoutCode(SAFE_CONTRACT_NAMES[key], infra[key]));
    if (lower(keccak256(code)) !== lower(hashes[key])) throw new Error(`Code hash mismatch for ${key}`);
  }
}
