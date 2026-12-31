import { formatUnits, parseUnits } from "ethers";
import list from "../../config/networks.json";

/**
 * SHI-349: what the scripts read of `config/networks.json`. No hardhat import, so `hardhat.config.ts` can use it.
 */
export type NetworkSettings = {
  key: string;
  id: number;
  name: string;
  isProduction: boolean;
  publicRpc: string;
  rpcEnv: string;
  juryVrf: { wrapper: string; confirmations: number } | null;
  /** Highest fees the scripts accept, in gwei; null where they do not send. */
  fees: { maxFee: string; maxPriorityFee: string } | null;
};

export type TxOverrides = { maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint };

type Env = Record<string, string | undefined>;

export const NETWORKS: NetworkSettings[] = Object.entries(list.networks).map(([key, network]) => ({ key, ...network }));
/** The in-process network: it is not in the list, and none of the limits apply to it. */
export const LOCAL_NETWORK = "hardhat";

const known = () => NETWORKS.map((network) => `${network.key} (${network.id})`).join(", ");

export function networkByKey(key: string): NetworkSettings {
  const network = NETWORKS.find((candidate) => candidate.key === key);
  if (!network) throw new Error(`Unknown network "${key}". config/networks.json has ${known()}.`);
  return network;
}

export function networkByChainId(id: number): NetworkSettings {
  const network = NETWORKS.find((candidate) => candidate.id === id);
  if (!network) throw new Error(`Unknown network id ${id}. config/networks.json has ${known()}.`);
  return network;
}

/** Where a deploy may run: the local network, and the test networks with fee limits. */
export const DEPLOY_NETWORKS = [LOCAL_NETWORK, ...NETWORKS.filter((network) => !network.isProduction && network.fees).map((network) => network.key)];

const gwei = (value: string) => parseUnits(value, "gwei");

/** The highest fees for this network; undefined on the local one. Throws where the scripts must not send. */
export function feeCaps(key: string): { maxFee: bigint; maxPriorityFee: bigint } | undefined {
  if (key === LOCAL_NETWORK) return undefined;
  const { fees } = networkByKey(key);
  if (!fees) throw new Error(`config/networks.json has no fee limits for ${key}, so the scripts do not send there.`);
  return { maxFee: gwei(fees.maxFee), maxPriorityFee: gwei(fees.maxPriorityFee) };
}

export function assertFeesUnderCaps(key: string, maxFeePerGas: bigint, maxPriorityFeePerGas: bigint): void {
  const caps = feeCaps(key);
  if (!caps || (maxFeePerGas <= caps.maxFee && maxPriorityFeePerGas <= caps.maxPriorityFee)) return;
  const { maxFee, maxPriorityFee } = networkByKey(key).fees!;
  throw new Error(
    `Refusing high gas config on ${key}. maxFeePerGas<=${maxFee} gwei and maxPriorityFeePerGas<=${maxPriorityFee} gwei required.`,
  );
}

export class BaseFeeTooHigh extends Error {}

/**
 * A transaction under the limit would never be mined while the network itself costs more. `chosen` is the most that one
 * transaction may pay, when that is less than the limit of the network.
 */
export function assertBaseFeeUnderCap(key: string, baseFee: bigint, chosen?: bigint): void {
  const cap = feeCaps(key)?.maxFee;
  const limit = chosen ?? cap;
  if (limit === undefined || baseFee <= limit) return;
  const above = limit === cap ? `the limit of ${formatUnits(limit, "gwei")} gwei` : `the ${formatUnits(limit, "gwei")} gwei that this transaction may pay`;
  throw new BaseFeeTooHigh(`The base fee of ${key} is ${formatUnits(baseFee, "gwei")} gwei, above ${above}.`);
}

/** MAX_FEE_PER_GAS_GWEI and MAX_PRIORITY_FEE_PER_GAS_GWEI, within the limits of the network. */
export function txOverridesFromEnv(key: string, env: Env = process.env): TxOverrides {
  const caps = feeCaps(key);
  const maxFeePerGas = env.MAX_FEE_PER_GAS_GWEI ? gwei(env.MAX_FEE_PER_GAS_GWEI) : undefined;
  const maxPriorityFeePerGas = env.MAX_PRIORITY_FEE_PER_GAS_GWEI ? gwei(env.MAX_PRIORITY_FEE_PER_GAS_GWEI) : undefined;
  assertFeesUnderCaps(key, maxFeePerGas ?? 0n, maxPriorityFeePerGas ?? 0n);
  // Where tips are ignored only the base fee is charged, so the limit itself is a safe offer
  if (caps?.maxPriorityFee === 0n) return { maxFeePerGas: maxFeePerGas ?? caps.maxFee, maxPriorityFeePerGas: 0n };
  return {
    ...(maxFeePerGas !== undefined ? { maxFeePerGas } : {}),
    ...(maxPriorityFeePerGas !== undefined ? { maxPriorityFeePerGas } : {}),
  };
}

/** The highest fees of the network, or the ones of the environment; none on the local network. */
export function highestTxOverrides(key: string, env: Env = process.env): TxOverrides {
  const caps = feeCaps(key);
  return { ...(caps ? { maxFeePerGas: caps.maxFee, maxPriorityFeePerGas: caps.maxPriorityFee } : {}), ...txOverridesFromEnv(key, env) };
}

/** Pause between operations, because public nodes limit the requests. */
export function rpcDelayMs(key: string, env: Env = process.env): number {
  const raw = env.RPC_OPERATION_DELAY_MS;
  if (raw !== undefined) {
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  }
  return key !== LOCAL_NETWORK && DEPLOY_NETWORKS.includes(key) ? 1000 : 0;
}
