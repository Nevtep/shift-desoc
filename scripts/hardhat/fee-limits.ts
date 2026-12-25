import { formatUnits, toQuantity } from "ethers";
import type { EthereumProvider } from "hardhat/types";
import { BaseFeeTooHigh, LOCAL_NETWORK, assertBaseFeeUnderCap, assertFeesUnderCaps, feeCaps, txOverridesFromEnv } from "./network-settings";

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

/** The node refused the transaction before it took it, because the base fee rose after it was read. */
const REFUSED_FEE = /(max fee per gas|fee cap) less than block base fee|maxFeePerGas .*too low for the next block/i;

const TIMES = {
  /** How long to wait for the base fee to come down, and how often to read it. */
  baseFee: 15 * 60_000,
  poll: 5_000,
  /** After this time, and then each time again, a transaction that is not mined is named. */
  notMined: 60_000,
};

/**
 * Every transaction of a Hardhat script goes through this provider, so no script can forget the limits. The local
 * network has none.
 */
export function limitFees(network: string, provider: EthereumProvider, times = TIMES): void {
  if (network === LOCAL_NETWORK) return;
  const request = provider.request.bind(provider);
  const send = provider.send.bind(provider);
  const ask: Request = (method, params) => request({ method, params });
  let sent = 0;

  /** Once something was sent, a high base fee is worth a wait: the rest of the run depends on it. */
  async function sendOnce(original: Transaction, submit: (tx: Transaction) => Promise<string>): Promise<string> {
    // With its nonce fixed, a second try can only take the place of the first
    const tx = { ...original, nonce: original.nonce ?? (await ask("eth_getTransactionCount", [original.from, "pending"])) };
    const deadline = Date.now() + times.baseFee;
    let told = false;
    for (;;) {
      try {
        const hash = await submit(await withinLimits(network, tx, ask));
        sent++;
        nameIfNotMined(hash, tx);
        return hash;
      } catch (error) {
        const { message } = error as Error;
        const high = error instanceof BaseFeeTooHigh;
        if (!high && !REFUSED_FEE.test(message)) throw error;
        if (high && sent === 0) throw new Error(`${message} Nothing was sent. Try later.`);
        if (Date.now() >= deadline) {
          const before = sent === 0 ? "Nothing was sent. Try later." : `${sent} transaction${sent === 1 ? " was" : "s were"} already sent. Run the same command again later: it finishes the work.`;
          throw new Error(`${message} It did not come down in ${times.baseFee / 60_000} minutes. ${before}`);
        }
        if (high && !told) console.warn(`⏳ ${message} Waiting for it to come down, at most ${times.baseFee / 60_000} minutes.`);
        told ||= high;
        await new Promise((resolve) => setTimeout(resolve, times.poll));
      }
    }
  }

  function nameIfNotMined(hash: string, tx: Transaction): void {
    const started = Date.now();
    const timer = setInterval(async () => {
      try {
        if (await ask("eth_getTransactionReceipt", [hash])) return clearInterval(timer);
        const [pending, block] = [await ask("eth_getTransactionByHash", [hash]).catch(() => null), await ask("eth_getBlockByNumber", ["latest", false])];
        const paysUpTo = quantity(pending?.maxFeePerGas ?? tx.maxFeePerGas);
        console.warn(
          `⏳ Transaction ${hash} (nonce ${Number(tx.nonce)}) is not mined after ${Math.round((Date.now() - started) / 1000)} seconds. ` +
            `${paysUpTo === undefined ? "T" : `It pays up to ${formatUnits(paysUpTo, "gwei")} gwei and t`}he base fee is ${formatUnits(BigInt(block.baseFeePerGas ?? 0), "gwei")} gwei. The script keeps waiting. ` +
            "If the base fee stays above, stop the script, replace the transaction with scripts/hardhat/bump-nonce.ts and run the same command again. " +
            "It cannot replace a transaction that already pays close to the limits of the network: the node wants both fees at least 10 % higher, so then only waiting is left.",
        );
      } catch {
        // The node did not answer: the next turn asks again
      }
    }, times.notMined);
    timer.unref?.(); // never keeps a finished script open
  }

  /** An estimate with fees fails while the base fee is above them, and the fees do not change it. */
  const withoutFees = ({ maxFeePerGas, maxPriorityFeePerGas, gasPrice, ...tx }: Transaction) => tx;
  const limited = (method: string, params: any, forward: (params: any) => Promise<any>): Promise<any> => {
    if (method === "eth_sendTransaction") return sendOnce(params[0], (tx) => forward([tx]));
    if (method === "eth_estimateGas") return forward([withoutFees(params[0]), ...params.slice(1)]);
    return forward(params);
  };
  provider.request = (args) => limited(args.method, args.params, (params) => request({ ...args, params }));
  provider.send = (method, params) => limited(method, params, (next) => send(method, next));
}
