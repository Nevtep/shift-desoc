import { BaseError, type Transport } from "viem";
import { buildRequest } from "viem/utils";

import { isEndedByContract } from "./contract-refusal";

/** The answer of a contract to eth_call, with the code of a revert (3): neither viem nor Ponder asks again for it. */
export class ContractAnswerError extends BaseError {
  code = 3;
  constructor(cause: Error) {
    super("The contract ended the call", { cause, name: "ContractAnswerError" });
  }
}

/**
 * A contract that burns all its gas, or reverts, gives the same answer each time it is asked (SHI-361). Ponder's request
 * queue asks again ten times for some of them ("out of gas" comes as -32603 from Anvil and -32000 from geth), and viem
 * asks again under it: about a minute for each read, which held every community behind one cheap event.
 *
 * Here an eth_call that the contract ended fails at once with a code nobody asks again for, and the indexer reads it as
 * the refusal it already knew it to be (src/rpc/contract-refusal.ts). Any other failure (a rate limit, a timeout, a node
 * that is behind, 5xx) goes on as before: viem asks again with the same count and delay, then Ponder does. Other methods
 * are not touched.
 */
export function withFinalContractAnswers(transport: Transport): Transport {
  return (options) => {
    const inner = transport(options);
    const call = buildRequest(
      async (args: any) => {
        try {
          // Zero retries for this one request, whatever the transport was given: http() prefers its own retryCount to
          // the one of the client, so http(url, { retryCount: 5 }) would otherwise ask six times.
          return await inner.request(args, { retryCount: 0 });
        } catch (error) {
          throw isEndedByContract(error) ? new ContractAnswerError(error as Error) : error;
        }
      },
      { retryCount: inner.config.retryCount, retryDelay: inner.config.retryDelay }
    );
    return {
      ...inner,
      request: (args: any, requestOptions?: any) => (args.method === "eth_call" ? call(args, requestOptions) : inner.request(args, requestOptions)),
    } as ReturnType<Transport>;
  };
}
