import type { Transport } from "viem";

const hasCode = (code: unknown) => typeof code === "string" && code.length > 2;

/**
 * Checks an empty answer about a contract before anybody believes it. A node that is behind, or fails, says "0x" for a
 * contract that works, and a contract that has nothing to say says the same. Ponder keeps every answer in its cache for
 * ever, so this goes below that cache: a wrong one throws here, is asked again, and is never kept.
 *
 * - No result at all is always a failure of the node.
 * - "0x" from a contract with code: the call is made again, and the second answer counts.
 * - "0x" from an address without code is believed only from a node that has that very block (it is asked by its hash) and
 *   gives the code of the registry there. So a module that destroyed itself does not stop the indexer.
 */
export function withCheckedEmptyAnswers(transport: Transport, registry: string): Transport {
  return (options) => {
    const inner = transport(options);
    const ask = inner.request as (args: { method: string; params: unknown[] }) => Promise<any>;

    const checked = async (method: string, params: any[]) => {
      const missing = (what: string, cause?: unknown) =>
        // Without a code, so that Ponder asks again
        new Error(`The node gave no answer that can be believed to ${method}: ${what}`, { cause });
      const answer = await ask({ method, params });
      if (answer == null) throw missing("no result");
      if (answer !== "0x") return answer;
      if (method === "eth_getStorageAt") throw missing("empty storage"); // it always has 32 bytes

      const [subject, block = "latest"] = params;
      const address = method === "eth_call" ? subject.to : subject;
      const evidence = async (evidenceMethod: string, evidenceParams: unknown[]) => {
        const result = await ask({ method: evidenceMethod, params: evidenceParams }).catch((error) => {
          throw missing(`${evidenceMethod} failed: ${error?.details ?? error?.message}`, error);
        });
        if (result == null) throw missing(`${evidenceMethod} has no result`);
        return result;
      };
      const { hash } = await evidence("eth_getBlockByNumber", [block, false]);
      const at = { blockHash: hash };

      const code = await evidence("eth_getCode", [address, at]);
      if (hasCode(code)) {
        if (method === "eth_getCode") return code;
        const second = await ask({ method, params: [subject, at] });
        if (second == null) throw missing("no result");
        return second;
      }
      if (!hasCode(await evidence("eth_getCode", [registry, at]))) throw missing("it does not have the code of the registry");
      return answer;
    };

    return {
      ...inner,
      request: (args: any) => (["eth_call", "eth_getCode", "eth_getStorageAt"].includes(args.method) ? checked(args.method, args.params) : inner.request(args)),
    } as ReturnType<Transport>;
  };
}
