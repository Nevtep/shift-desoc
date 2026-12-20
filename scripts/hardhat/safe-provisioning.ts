import fs from "fs";
import path from "path";
import { AbiCoder, Contract, Interface, keccak256, solidityPacked, ZeroAddress, getAddress } from "ethers";

/**
 * SHI-245: Safe v1.5.0 provisioning shared by the Hardhat deploy scripts.
 * Pure ethers (no hardhat import) so it can be reused and unit-tested with any provider/signer.
 */

export const SAFE_GUARD_SLOT = "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8";
export const SAFE_FALLBACK_HANDLER_SLOT = "0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5";
export const SAFE_MODULE_GUARD_SLOT = "0xb104e0b93118902c651344349b610029d694cfdec91c589c91ebafbcd0289947";
export const SAFE_SINGLETON_SLOT = 0n;

export type SafeInfra = {
  safeL2: string;
  safeProxyFactory: string;
  /** TokenCallbackHandler: token callbacks only, NO EIP-1271 isValidSignature (permit/Permit2 cannot bypass the guard). */
  fallbackHandler: string;
};

export type SafeChainConstants = SafeInfra & {
  /** keccak256 of the deployed runtime code, per contract. */
  codeHashes: { safeL2: string; safeProxyFactory: string; fallbackHandler: string };
  safeHandoffHelper: string | null;
};

const SAFE_ABI = [
  "function setup(address[] owners,uint256 threshold,address to,bytes data,address fallbackHandler,address paymentToken,uint256 payment,address paymentReceiver)",
  "function getOwners() view returns (address[])",
  "function getThreshold() view returns (uint256)",
  "function getStorageAt(uint256 offset,uint256 length) view returns (bytes)",
  "function getModulesPaginated(address start,uint256 pageSize) view returns (address[] array,address next)",
  "function execTransaction(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,bytes signatures) payable returns (bool)",
  "function setGuard(address guard)",
  "function setModuleGuard(address moduleGuard)",
];
const FACTORY_ABI = [
  "function createProxyWithNonce(address singleton,bytes initializer,uint256 saltNonce) returns (address proxy)",
  "function proxyCreationCode() pure returns (bytes)",
];
const HELPER_ABI = ["function completeHandoff(address timelock)"];

export const safeInterface = new Interface(SAFE_ABI);
const helperInterface = new Interface(HELPER_ABI);

export function loadSafeConstants(chainId: number | bigint, file?: string): SafeChainConstants {
  const p = file ?? path.join(__dirname, "../../config/safe-deployments.json");
  const raw = JSON.parse(fs.readFileSync(p, "utf8")) as {
    chains: Record<string, Record<string, { address: string; codeHash: string } | null>>;
  };
  const chain = raw.chains[String(chainId)];
  if (!chain) throw new Error(`No canonical Safe v1.5.0 deployment recorded for chain ${chainId}`);
  const pick = (k: string) => {
    const e = chain[k];
    if (!e) throw new Error(`Safe constants for chain ${chainId} miss ${k}`);
    return e;
  };
  const helper = (chain as unknown as { safeHandoffHelper: string | null }).safeHandoffHelper;
  return {
    safeL2: pick("safeL2").address,
    safeProxyFactory: pick("safeProxyFactory").address,
    fallbackHandler: pick("tokenCallbackHandler").address,
    codeHashes: {
      safeL2: pick("safeL2").codeHash,
      safeProxyFactory: pick("safeProxyFactory").codeHash,
      fallbackHandler: pick("tokenCallbackHandler").codeHash,
    },
    safeHandoffHelper: helper ?? null,
  };
}

/**
 * Salt nonce of the community treasury Safe: uint256(keccak256(abi.encode(communityId, "treasury"))), and with the number
 * of the attempt at the end when the Safes of the earlier ones are already in use.
 */
export function treasurySaltNonce(communityId: number | bigint, attempt = 0): bigint {
  const [types, values] = attempt === 0 ? [[], []] : [["uint256"], [attempt]];
  return BigInt(keccak256(AbiCoder.defaultAbiCoder().encode(["uint256", "string", ...types], [communityId, "treasury", ...values])));
}

export function buildSetupData(owners: string[], threshold: number, fallbackHandler: string): string {
  return safeInterface.encodeFunctionData("setup", [owners, threshold, ZeroAddress, "0x", fallbackHandler, ZeroAddress, 0, ZeroAddress]);
}

/** CREATE2 address of `SafeProxyFactory.createProxyWithNonce(singleton, setup, saltNonce)`. */
export async function predictSafeAddress(
  provider: any,
  infra: SafeInfra,
  setupData: string,
  saltNonce: bigint,
): Promise<string> {
  const factory = new Contract(infra.safeProxyFactory, FACTORY_ABI, provider);
  const creationCode: string = await factory.proxyCreationCode();
  const salt = keccak256(solidityPacked(["bytes32", "uint256"], [keccak256(setupData), saltNonce]));
  const initCodeHash = keccak256(solidityPacked(["bytes", "uint256"], [creationCode, BigInt(infra.safeL2)]));
  const hash = keccak256(solidityPacked(["bytes1", "address", "bytes32", "bytes32"], ["0xff", infra.safeProxyFactory, salt, initCodeHash]));
  return getAddress("0x" + hash.slice(-40));
}

export type SafeExpectation = {
  singleton: string;
  owners: string[];
  threshold: number;
  fallbackHandler: string;
  /** undefined = do not check; ZeroAddress = must be unset. */
  guard?: string;
  moduleGuard?: string;
  noModules?: boolean;
};

const lower = (a: string) => a.toLowerCase();
const slotAddress = (word: string) => getAddress("0x" + word.slice(-40));

/** Reads the live Safe and throws on any difference with `expected` (a pre-deployed hostile proxy fails here). */
export async function assertSafeConfig(provider: any, safeAddress: string, expected: SafeExpectation): Promise<void> {
  const safe = new Contract(safeAddress, SAFE_ABI, provider);
  const readSlot = async (slot: string | bigint) => slotAddress(await safe.getStorageAt(slot, 1));
  const singleton = await readSlot(SAFE_SINGLETON_SLOT);
  if (lower(singleton) !== lower(expected.singleton)) throw new Error(`Safe singleton mismatch: ${singleton}`);
  const owners: string[] = await safe.getOwners();
  const want = expected.owners.map(lower).sort();
  const have = owners.map(lower).sort();
  if (want.length !== have.length || want.some((o, i) => o !== have[i])) throw new Error(`Safe owners mismatch: ${owners.join(",")}`);
  const threshold = Number(await safe.getThreshold());
  if (threshold !== expected.threshold) throw new Error(`Safe threshold mismatch: ${threshold}`);
  const fb = await readSlot(SAFE_FALLBACK_HANDLER_SLOT);
  if (lower(fb) !== lower(expected.fallbackHandler)) throw new Error(`Safe fallback handler mismatch: ${fb}`);
  if (expected.guard !== undefined) {
    const g = await readSlot(SAFE_GUARD_SLOT);
    if (lower(g) !== lower(expected.guard)) throw new Error(`Safe guard mismatch: ${g}`);
  }
  if (expected.moduleGuard !== undefined) {
    const g = await readSlot(SAFE_MODULE_GUARD_SLOT);
    if (lower(g) !== lower(expected.moduleGuard)) throw new Error(`Safe module guard mismatch: ${g}`);
  }
  if (expected.noModules) {
    const [modules] = await safe.getModulesPaginated("0x0000000000000000000000000000000000000001", 10);
    if (modules.length > 0) throw new Error(`Safe has enabled modules: ${modules.join(",")}`);
  }
}

/** Verifies that the canonical Safe contracts at `infra` carry the recorded runtime code hashes. */
export async function assertSafeInfraCodeHashes(provider: any, infra: SafeInfra, hashes: SafeChainConstants["codeHashes"]): Promise<void> {
  for (const k of ["safeL2", "safeProxyFactory", "fallbackHandler"] as const) {
    const code = await provider.getCode(infra[k]);
    if (code === "0x") {
      const name = { safeL2: "SafeL2", safeProxyFactory: "SafeProxyFactory", fallbackHandler: "TokenCallbackHandler" }[k];
      throw new Error(`Safe's ${name} (${infra[k]}) has no code on this network: no community treasury can be created until it is published there.`);
    }
    if (lower(keccak256(code)) !== lower(hashes[k])) throw new Error(`Code hash mismatch for ${k}`);
  }
}

async function hasGuard(provider: any, safe: string): Promise<boolean> {
  const words: string[] = await Promise.all([SAFE_GUARD_SLOT, SAFE_MODULE_GUARD_SLOT].map((slot) => provider.getStorage(safe, slot)));
  return words.some((word) => BigInt(word) !== 0n);
}

export type ProvisionResult = { safe: string; created: boolean };

/**
 * Creates (or reuses) the community treasury Safe at its deterministic address. Creation callback is address(0).
 * When code already exists, the Safe is VERIFIED before reuse: any mismatch throws.
 * A Safe with a guard is never reused. Only its owner can install one, so it belongs to a run that stopped, or to a
 * community of another registry, where the ids start again. It stays as it is, and the next salt gives a new Safe.
 */
export async function provisionTreasurySafe(args: {
  signer: any;
  infra: SafeInfra;
  /** Expected runtime code hashes of the three Safe contracts: checked BEFORE anything is created (S20, every chain). */
  codeHashes: SafeChainConstants["codeHashes"];
  communityId: number | bigint;
  owners: string[];
  threshold: number;
  txOverrides?: Record<string, unknown>;
}): Promise<ProvisionResult> {
  const { signer, infra, communityId, owners, threshold } = args;
  const provider = signer.provider;
  await assertSafeInfraCodeHashes(provider, infra, args.codeHashes);
  const setup = buildSetupData(owners, threshold, infra.fallbackHandler);
  let attempt = 0;
  let nonce = treasurySaltNonce(communityId);
  let predicted = await predictSafeAddress(provider, infra, setup, nonce);
  while (await hasGuard(provider, predicted)) {
    console.log(`ℹ️  The Safe ${predicted} already has a guard of another deploy. It is not touched: this community gets a new one.`);
    nonce = treasurySaltNonce(communityId, ++attempt);
    predicted = await predictSafeAddress(provider, infra, setup, nonce);
  }
  const expectation: SafeExpectation = { singleton: infra.safeL2, owners, threshold, fallbackHandler: infra.fallbackHandler };
  if ((await provider.getCode(predicted)) !== "0x") {
    await assertSafeConfig(provider, predicted, expectation);
    return { safe: predicted, created: false };
  }
  const factory = new Contract(infra.safeProxyFactory, FACTORY_ABI, signer);
  await (await factory.createProxyWithNonce(infra.safeL2, setup, nonce, args.txOverrides ?? {})).wait();
  await assertSafeConfig(provider, predicted, expectation);
  return { safe: predicted, created: true };
}

/** Pre-validated signature: bytes32(owner) | 0 | 0x01. The sender of execTransaction must be `owner`. */
export function preValidatedSignature(owner: string): string {
  return solidityPacked(["bytes32", "bytes32", "uint8"], ["0x" + "00".repeat(12) + owner.slice(2), "0x" + "00".repeat(32), 1]);
}

/** Executes `data` against `to` from the Safe, signed by `signer` (a single-owner, threshold-1 admin Safe). */
export async function execAsOwner(args: {
  signer: any;
  safe: string;
  to: string;
  data: string;
  operation?: 0 | 1;
  txOverrides?: Record<string, unknown>;
}): Promise<void> {
  const owner = await args.signer.getAddress();
  const safe = new Contract(args.safe, SAFE_ABI, args.signer);
  const tx = await safe.execTransaction(
    args.to, 0, args.data, args.operation ?? 0, 0, 0, 0, ZeroAddress, ZeroAddress, preValidatedSignature(owner), args.txOverrides ?? {},
  );
  await tx.wait();
}

/** First install is unguarded by construction: module guard first, then the transaction guard. */
export async function installTreasuryGuard(args: { signer: any; safe: string; guard: string; txOverrides?: Record<string, unknown> }): Promise<void> {
  const { signer, safe, guard, txOverrides } = args;
  await execAsOwner({ signer, safe, to: safe, data: safeInterface.encodeFunctionData("setModuleGuard", [guard]), txOverrides });
  await execAsOwner({ signer, safe, to: safe, data: safeInterface.encodeFunctionData("setGuard", [guard]), txOverrides });
}

/** DelegateCall of SafeHandoffHelper.completeHandoff(timelock): owners end [timelock], threshold 1. */
export async function completeSafeHandoff(args: {
  signer: any;
  safe: string;
  helper: string;
  timelock: string;
  txOverrides?: Record<string, unknown>;
}): Promise<void> {
  await execAsOwner({
    signer: args.signer,
    safe: args.safe,
    to: args.helper,
    data: helperInterface.encodeFunctionData("completeHandoff", [args.timelock]),
    operation: 1,
    txOverrides: args.txOverrides,
  });
}

export const SAFE_DEFAULT_THRESHOLD = (adminOwners: number) => (adminOwners >= 3 ? 2 : 1);
