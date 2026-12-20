import { toQuantity } from "ethers";
import type { EthereumProvider } from "hardhat/types";
import { LOCAL_NETWORK, assertBaseFeeUnderCap, assertFeesUnderCaps, feeCaps, txOverridesFromEnv } from "./network-settings";

type Request = (method: string, params?: unknown[]) => Promise<any>;
type Transaction = Record<string, string | undefined>;

const quantity = (value: string | undefined) => (value === undefined ? undefined : BigInt(value));
const smallest = (a: bigint, b: bigint) => (a < b ? a : b);

/**
 * The fees of one transaction. What the script or the environment chose stays, and stops above the limits. The rest
 * comes from the latest block and from the tip that the node suggests, never above the limits: the suggestion of a node
 * is not a reason to pay more.
 */
async function withinLimits(network: string, tx: Transaction, ask: Request): Promise<Transaction> {
  const caps = feeCaps(network)!;
  if (tx.gasPrice !== undefined) {
    throw new Error(`A transaction with gasPrice pays all of it, also above the tip limit of ${network}. Use maxFeePerGas and maxPriorityFeePerGas.`);
  }
  const chosen = txOverridesFromEnv(network);
  const baseFee = BigInt((await ask("eth_getBlockByNumber", ["latest", false])).baseFeePerGas ?? 0);
  assertBaseFeeUnderCap(network, baseFee);
  const suggestedTip = async () => {
    // A node that suggests nothing: the limit, so the transaction is not left waiting
    const suggested = await ask("eth_maxPriorityFeePerGas").then(BigInt, () => caps.maxPriorityFee);
    return smallest(suggested, caps.maxPriorityFee);
  };
  const tip = quantity(tx.maxPriorityFeePerGas) ?? chosen.maxPriorityFeePerGas ?? (await suggestedTip());
  const maxFee = quantity(tx.maxFeePerGas) ?? chosen.maxFeePerGas ?? smallest(2n * baseFee + tip, caps.maxFee);
  assertFeesUnderCaps(network, maxFee, tip);
  assertBaseFeeUnderCap(network, baseFee, maxFee);
  return { ...tx, maxFeePerGas: toQuantity(maxFee), maxPriorityFeePerGas: toQuantity(smallest(tip, maxFee)) };
}

/**
 * Every transaction of a Hardhat script goes through this provider, so no script can forget the limits. The local
 * network has none.
 */
export function limitFees(network: string, provider: EthereumProvider): void {
  if (network === LOCAL_NETWORK) return;
  const request = provider.request.bind(provider);
  const send = provider.send.bind(provider);
  const ask: Request = (method, params) => request({ method, params });
  const checked = async (method: string, params: unknown): Promise<any> =>
    method === "eth_sendTransaction" ? [await withinLimits(network, (params as Transaction[])[0], ask)] : params;
  provider.request = async (args) => request({ ...args, params: await checked(args.method, args.params) });
  provider.send = async (method, params) => send(method, await checked(method, params));
}
