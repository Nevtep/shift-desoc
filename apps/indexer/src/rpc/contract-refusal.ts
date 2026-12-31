const causesOf = (error: any): any[] => {
  const chain: any[] = [];
  for (let cause = error; cause && chain.length < 10; cause = cause.cause) chain.push(cause);
  return chain;
};

/** How nodes (geth, reth, hardhat) name a call that the contract itself ended. */
const ENDED_BY_CONTRACT =
  /^(evm error:? |vm exception while processing transaction: )?(execution reverted|revert(ed)?\b|out ?of ?gas|invalid ?(fe ?)?opcode|opcode ?not ?found|stack ?(under|over)flow|invalid ?jump|return ?data ?out ?of ?bounds|write protection)/i;

/** Parity, Nethermind and some providers say "VM execution error." for any end of a call, and the reason apart, in `data`. */
const isRevertInData = ({ code, data }: any) => code === -32015 && typeof data === "string" && (ENDED_BY_CONTRACT.test(data) || /^0x[0-9a-f]{2,}$/i.test(data));

/**
 * Whether a failed read is the answer of the contract: it reverted, or gave data that its ABI cannot decode. Asking again
 * gives the same. An empty answer counts too, because src/rpc/empty-answers.ts has already checked it. Anything else (no connection, rate limit, an error of the node) is not an answer and must be retried.
 *
 * viem also names `ContractFunctionRevertedError` an internal error of the node (-32603), so the name is not enough.
 */
export const isContractRefusal = (error: unknown): boolean => {
  const chain = causesOf(error);
  if (chain[0]?.name !== "ContractFunctionExecutionError") return false;
  const reverted = chain.find((cause) => cause.name === "ContractFunctionRevertedError");
  if (reverted) return /^0x[0-9a-f]{2,}$/i.test(reverted.raw ?? "") || ENDED_BY_CONTRACT.test(reverted.reason ?? "");
  // viem wraps in CallExecutionError every failure of the call. Without it the call worked and its data was wrong.
  const failedCall = chain.some((cause) => cause.name === "CallExecutionError");
  return !failedCall || isEndedByContract(error);
};

/**
 * Whether what the node said about a failed call is that the contract ended it (a revert, out of gas...). It reads only
 * the node's own message (viem's `details`) and the data of the error, never viem's message, which holds the URL.
 *
 * An HTTP failure (429, 5xx) is never one, whatever its text says: viem puts the status text, or the body, in `details`,
 * and a failure that may pass must stop the indexer, not skip the event (SHI-361).
 */
export const isEndedByContract = (error: unknown): boolean => {
  const chain = causesOf(error);
  if (chain.some((cause) => typeof cause.status === "number")) return false;
  return chain.some((cause) => ENDED_BY_CONTRACT.test(cause.details ?? "") || isRevertInData(cause));
};
